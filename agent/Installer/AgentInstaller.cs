using System;
using System.Diagnostics;
using System.IO;
using System.Net.Http;
using System.Net.Http.Json;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Threading;
using System.Threading.Tasks;

namespace ScriptRunnerAgent.Installer;

/// <summary>
/// Silent, unattended installer for the ScriptRunner Windows agent.
///
/// The installer never creates a window, never prompts for input, and writes
/// all progress and failures to C:\ProgramData\ScriptRunner\Logs\installer.log.
/// Enrollment credentials are read from a configuration file next to the
/// installer (or supplied with /config=) so they never appear on a command
/// line or in the log.
/// </summary>
public static class AgentInstaller
{
    public const string ServiceName = "ScriptRunnerAgent";
    public const string DefaultVercelUrl = "https://scriptrunner-dasboard.vercel.app";
    public const string DefaultAnonKey = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InVoYmFkZm9wZm9sd3dvb3F6emJiIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTI2ODE1NDYsImV4cCI6MjEwODI1NzU0Nn0.3pEWvB4ulsAPt78COTjmqYFSgXWDP_7vbaR4KBu0MJ4";
    // No default key. Shipping a placeholder here made a double-click install look
    // successful while every enrollment attempt failed against the backend with
    // "Enrollment key is not valid", retrying forever and never appearing in the
    // dashboard. Without a key the agent now says so explicitly.
    public const string DefaultEnrollmentKey = "";

    /// <summary>Windows Installer compatible process exit codes.</summary>
    public static class ExitCodes
    {
        public const int Success = 0;
        public const int InvalidCommandLine = 2;
        public const int AccessDenied = 5;
        public const int UserCancelled = 1602;
        public const int InstallFailure = 1603;
        public const int AlreadyInstalled = 1605;
        public const int RebootRequired = 3010;
    }

    public sealed class InstallOptions
    {
        public string InstallDirectory { get; init; } = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "ScriptRunnerAgent");

        public string StateDirectory { get; init; } = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData),
            "ScriptRunnerAgent", "state");

        /// <summary>Path to the appsettings.json holding endpoint + enrollment configuration.</summary>
        public string? ConfigPath { get; init; }

        /// <summary>Keep the existing device identity (upgrade / reinstall).</summary>
        public bool PreserveIdentity { get; init; } = true;

        /// <summary>/norestart is accepted; the installer never reboots the machine.</summary>
        public bool NoRestart { get; init; } = true;

        /// <summary>
        /// True only for a double-click with no switches. An unattended or
        /// scripted install must never open a window that could stall it.
        /// </summary>
        public bool Interactive { get; init; }
    }

    public static string AgentVersion =>
        Assembly.GetExecutingAssembly().GetName().Version?.ToString(3) ?? "1.0.0";

    /// <summary>
    /// Directory of the running executable.
    ///
    /// A single-file publish with IncludeAllContentForSelfExtract runs from a
    /// temporary extraction folder, so AppContext.BaseDirectory is NOT where
    /// appsettings.json is written - the executable's own directory is. Reading
    /// the configuration from the process base directory made every published
    /// installer silently fall back to defaults with no enrollment key.
    /// </summary>
    public static string ExecutableDirectory
    {
        get
        {
            try
            {
                string? exePath = Environment.ProcessPath;
                string? directory = string.IsNullOrWhiteSpace(exePath) ? null : Path.GetDirectoryName(exePath);
                if (!string.IsNullOrWhiteSpace(directory))
                {
                    return directory;
                }
            }
            catch
            {
                // Fall through to the process base directory.
            }

            return AppContext.BaseDirectory;
        }
    }

    public static string GetLogPath()
    {
        try
        {
            string logs = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData),
                "ScriptRunner", "Logs");
            Directory.CreateDirectory(logs);
            return Path.Combine(logs, "installer.log");
        }
        catch
        {
            string local = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "ScriptRunner", "Logs");
            Directory.CreateDirectory(local);
            return Path.Combine(local, "installer.log");
        }
    }

    public static void Log(string message)
    {
        try
        {
            string path = GetLogPath();
            string line = $"[{DateTime.UtcNow:yyyy-MM-dd HH:mm:ss.fffZ}] {message}{Environment.NewLine}";
            File.AppendAllText(path, line);
        }
        catch
        {
            // Logging must never crash a silent installation.
        }
    }

    public static bool IsAdministrator()
    {
        try
        {
            var identity = WindowsIdentity.GetCurrent();
            var principal = new WindowsPrincipal(identity);
            return principal.IsInRole(WindowsBuiltInRole.Administrator);
        }
        catch
        {
            return false;
        }
    }

    /// <summary>
    /// Starts an elevated copy of this executable with the same arguments and
    /// waits for it. Normal Windows UAC behaviour is preserved; nothing is
    /// bypassed. Returns false when elevation is declined or unavailable.
    /// </summary>
    public static bool TryRelaunchElevated(string[] args, out int exitCode)
    {
        exitCode = ExitCodes.AccessDenied;
        try
        {
            var psi = new ProcessStartInfo
            {
                FileName = Environment.ProcessPath ?? Environment.GetCommandLineArgs()[0],
                UseShellExecute = true,
                Verb = "runas"
            };
            foreach (var arg in args)
            {
                psi.ArgumentList.Add(arg);
            }

            using var proc = Process.Start(psi);
            if (proc is null)
            {
                Log("FAILED: could not start an elevated installer process.");
                return false;
            }

            proc.WaitForExit();
            exitCode = proc.ExitCode;
            return true;
        }
        catch (Exception ex)
        {
            Log($"FAILED: elevation was declined or unavailable ({ex.GetType().Name}). Administrator privileges are required.");
            return false;
        }
    }

    private static void KillOtherAgentProcesses()
    {
        int currentPid = Environment.ProcessId;
        try
        {
            foreach (var proc in Process.GetProcessesByName("ScriptRunnerAgent"))
            {
                if (proc.Id == currentPid) continue;
                try
                {
                    proc.Kill(entireProcessTree: true);
                    proc.WaitForExit(2000);
                    Log($"Stopped a running agent process (PID {proc.Id}).");
                }
                catch
                {
                    // Best effort.
                }
            }
        }
        catch
        {
            // Best effort.
        }
    }

    // ---------------------------------------------------------------------
    // Install
    // ---------------------------------------------------------------------

    public static async Task<int> InstallAsync(InstallOptions options, Action<int, string>? reportProgress = null)
    {
        void Report(int percent, string message)
        {
            reportProgress?.Invoke(percent, message);
            Log(message);
        }

        try
        {
            Log("=== Installation started ===");
            Log($"Agent version: {AgentVersion}");
            Log($"Host: {Environment.MachineName} | OS: {RuntimeInformation.OSDescription}");

            if (!IsAdministrator())
            {
                Log($"FAILED: administrator privileges are required. Error code {ExitCodes.AccessDenied}.");
                return ExitCodes.AccessDenied;
            }

            string installDir = options.InstallDirectory;
            string stateDir = options.StateDirectory;
            string workDir = Path.Combine(Path.GetDirectoryName(stateDir) ?? stateDir, "work");
            string identityFile = Path.Combine(stateDir, "device.json");
            string statusFile = Path.Combine(stateDir, "enrollment-status.json");

            Report(10, $"Preparing installation directory {installDir}.");
            Directory.CreateDirectory(installDir);
            Directory.CreateDirectory(stateDir);
            Directory.CreateDirectory(workDir);

            RunCommandTimed("sc.exe", $"stop {ServiceName}", 20000);
            KillOtherAgentProcesses();
            await Task.Delay(800);

            // Reinstalls and upgrades reuse the existing identity so repeated
            // runs never create duplicate device registrations.
            if (!options.PreserveIdentity)
            {
                Log("Fresh identity requested; removing the existing device identity.");
                TryDelete(identityFile);
                TryDelete(statusFile);
            }
            else if (File.Exists(identityFile))
            {
                Log("Existing device identity found; it will be preserved for this upgrade/reinstall.");
            }

            Directory.CreateDirectory(stateDir);
            RestrictDirectory(stateDir);

            var identity = LoadOrCreateIdentity(identityFile);
            string deviceId = identity["device_id"]?.GetValue<string>() ?? string.Empty;
            string installId = identity["install_id"]?.GetValue<string>() ?? string.Empty;
            string existingApiKey = identity["device_api_key"]?.GetValue<string>() ?? string.Empty;
            Log($"Local device identity prepared (device ID {deviceId}).");

            // Deploy the executable.
            Report(25, "Deploying agent binaries.");
            string currentExePath = Environment.ProcessPath ?? Environment.GetCommandLineArgs()[0];
            string targetExePath = Path.Combine(installDir, "ScriptRunnerAgent.exe");

            if (!string.Equals(currentExePath, targetExePath, StringComparison.OrdinalIgnoreCase))
            {
                bool copied = false;
                for (int attempt = 1; attempt <= 5 && !copied; attempt++)
                {
                    try
                    {
                        File.Copy(currentExePath, targetExePath, overwrite: true);
                        copied = true;
                    }
                    catch (Exception ex)
                    {
                        Log($"Binary copy attempt {attempt} failed ({ex.GetType().Name}); retrying.");
                        KillOtherAgentProcesses();
                        await Task.Delay(700);
                    }
                }

                if (!copied)
                {
                    Log($"FAILED: could not deploy the agent binary to {targetExePath}. Error code {ExitCodes.InstallFailure}.");
                    return ExitCodes.InstallFailure;
                }
            }
            Log($"Agent binary deployed to {targetExePath}.");

            // Write configuration. Identity/credential fields are always blank
            // in the on-disk config; the credential lives only in device.json.
            Report(40, "Writing service configuration.");
            var config = LoadConfiguration(options);
            string endpointUrl = GetString(config, "SupabaseUrl") ?? DefaultVercelUrl;
            if (endpointUrl.Contains("localhost", StringComparison.OrdinalIgnoreCase) ||
                endpointUrl.Contains("your-project", StringComparison.OrdinalIgnoreCase) ||
                !endpointUrl.StartsWith("http", StringComparison.OrdinalIgnoreCase))
            {
                endpointUrl = DefaultVercelUrl;
            }

            string anonKey = GetString(config, "SupabaseAnonKey") ?? DefaultAnonKey;
            string enrollmentKey = GetString(config, "EnrollmentKey") ?? DefaultEnrollmentKey;

            if (config["ScriptRunner"] is not JsonObject sr)
            {
                config["ScriptRunner"] = sr = new JsonObject();
            }
            sr["SupabaseUrl"] = endpointUrl;
            sr["SupabaseAnonKey"] = anonKey;
            sr["EnrollmentKey"] = enrollmentKey;
            sr["DeviceId"] = "";
            sr["DeviceApiKey"] = "";
            sr["LocalStateDirectory"] = stateDir;
            sr["WorkingDirectory"] = workDir;

            string targetConfigFile = Path.Combine(installDir, "appsettings.json");
            File.WriteAllText(
                targetConfigFile,
                config.ToJsonString(new JsonSerializerOptions { WriteIndented = true }));
            RestrictFile(targetConfigFile);
            Log($"Configuration written to {targetConfigFile}.");

            // Enrollment. Reuse a stored credential; otherwise enroll now with
            // the organization key. The key and the returned device credential
            // are never logged.
            Report(55, $"Enrolling {Environment.MachineName} with the organization.");
            bool enrolledNow = false;
            if (!string.IsNullOrEmpty(existingApiKey))
            {
                Log("Existing device credential is present; skipping re-enrollment to avoid duplicate registrations.");
                WriteStatusFile(statusFile, "Authorized", deviceId, null);
                enrolledNow = true;
            }
            else if (string.IsNullOrWhiteSpace(enrollmentKey))
            {
                // Installing without a key used to report success while the
                // computer could never register, so it silently never appeared
                // in the dashboard. Fail loudly instead.
                const string message =
                    "No organization enrollment key is configured, so this computer cannot register with the dashboard. " +
                    "Generate a key under Dashboard > Downloads, put it in appsettings.local.json next to this installer, and run it again.";
                Log($"FAILED: {message} Error code {ExitCodes.InstallFailure}.");
                WriteStatusFile(statusFile, "NotEnrolled", deviceId, "No organization enrollment key configured");
                ShowErrorDialog(message, options.Interactive);
                return ExitCodes.InstallFailure;
            }
            else
            {
                var result = await EnrollDirectlyAsync(endpointUrl, anonKey, enrollmentKey, deviceId, installId);
                if (!result.success && result.fatal)
                {
                    // A rejected key (revoked, expired, or never existed) is not
                    // transient: retrying in the background can never succeed and
                    // the computer would silently never register. This is what a
                    // stale installer ZIP looks like, so say so explicitly.
                    string message =
                        "This installer's enrollment key was rejected by the dashboard server" +
                        (string.IsNullOrWhiteSpace(result.error) ? "" : $" ({result.error})") +
                        ". The installer package is expired or revoked. Download a fresh installer " +
                        "package from Dashboard > Downloads and run it again.";
                    Log($"FAILED: {message} Error code {ExitCodes.InstallFailure}.");
                    WriteStatusFile(statusFile, "Rejected", deviceId, result.error);
                    ShowErrorDialog(message, options.Interactive);
                    return ExitCodes.InstallFailure;
                }

                if (result.success && !string.IsNullOrEmpty(result.apiKey))
                {
                    identity["device_id"] = result.deviceId ?? deviceId;
                    identity["device_api_key"] = result.apiKey;
                    identity["organization_id"] = result.orgId;
                    identity["enrollment_status"] = "enrolled";
                    identity["enrolled_at"] = DateTimeOffset.UtcNow.ToString("o");
                    if (identity["created_at"] is null)
                    {
                        identity["created_at"] = DateTimeOffset.UtcNow.ToString("o");
                    }
                    SaveIdentity(identityFile, identity);
                    WriteStatusFile(statusFile, "Authorized", identity["device_id"]?.GetValue<string>() ?? deviceId, null);
                    Log($"Enrollment completed for device {identity["device_id"]?.GetValue<string>()}.");
                    enrolledNow = true;
                }
                else
                {
                    Log($"WARNING: enrollment did not complete ({result.error ?? "no response"}). The service will retry automatically in the background.");
                    WriteStatusFile(statusFile, "Enrolling", deviceId, result.error);
                }
            }

            // Register and start the Windows Service.
            Report(80, "Installing and starting the Windows Service.");
            string serviceError;
            bool serviceRunning = RegisterAndStartService(targetExePath, out serviceError);
            if (!serviceRunning)
            {
                Log($"WARNING: Windows Service could not be installed or started ({serviceError}); falling back to background worker.");
                StartBackgroundWorkerFallback(targetExePath);
            }
            else
            {
                Log("Windows Service installed and running.");
            }

            if (enrolledNow)
            {
                await SendInitialHeartbeatAsync(
                    endpointUrl,
                    identity["device_id"]?.GetValue<string>() ?? deviceId,
                    identity["device_api_key"]?.GetValue<string>() ?? string.Empty);
            }

            Report(100, $"Installation complete. {Environment.MachineName} is installed and the service is running.");
            Log("=== Installation completed successfully ===");
            return ExitCodes.Success;
        }
        catch (Exception ex)
        {
            Log($"FAILED: unexpected installation error ({ex.GetType().Name}: {ex.Message}). Error code {ExitCodes.InstallFailure}.");
            return ExitCodes.InstallFailure;
        }
    }

    // ---------------------------------------------------------------------
    // Uninstall
    // ---------------------------------------------------------------------

    public static int Uninstall(bool keepState)
    {
        try
        {
            Log("=== Uninstallation started ===");
            Log($"Agent version: {AgentVersion}");

            if (!IsAdministrator())
            {
                Log($"FAILED: administrator privileges are required. Error code {ExitCodes.AccessDenied}.");
                return ExitCodes.AccessDenied;
            }

            RunCommandTimed("sc.exe", $"stop {ServiceName}", 20000);
            KillOtherAgentProcesses();
            Thread.Sleep(600);
            int deleteExit = RunCommandTimed("sc.exe", $"delete {ServiceName}", 20000);
            Log($"Service removal exit code: {deleteExit}.");

            string installDir = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "ScriptRunnerAgent");
            string stateRoot = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "ScriptRunnerAgent");

            TryDeleteDirectory(installDir, "installation directory");
            TryDeleteDirectory(Path.Combine(stateRoot, "work"), "working directory");
            TryDeleteDirectory(Path.Combine(stateRoot, "packages"), "package directory");
            if (!keepState)
            {
                TryDeleteDirectory(Path.Combine(stateRoot, "state"), "device state");
            }
            else
            {
                Log("Device state preserved by request.");
            }

            Log("=== Uninstallation completed successfully ===");
            return ExitCodes.Success;
        }
        catch (Exception ex)
        {
            Log($"FAILED: uninstallation error ({ex.GetType().Name}: {ex.Message}). Error code {ExitCodes.InstallFailure}.");
            return ExitCodes.InstallFailure;
        }
    }

    // ---------------------------------------------------------------------
    // Configuration and identity
    // ---------------------------------------------------------------------

    private static JsonObject LoadConfiguration(InstallOptions options)
    {
        var config = new JsonObject();
        bool loaded = false;

        try
        {
            string? path = options.ConfigPath;
            if (string.IsNullOrWhiteSpace(path))
            {
                string besideInstaller = Path.Combine(ExecutableDirectory, "appsettings.json");
                if (File.Exists(besideInstaller)) path = besideInstaller;
            }

            if (!string.IsNullOrWhiteSpace(path) && File.Exists(path))
            {
                Log($"Reading installation configuration from {path}.");
                if (JsonNode.Parse(File.ReadAllText(path)) is JsonObject parsed)
                {
                    MergeJson(config, parsed);
                    loaded = true;
                }
            }
        }
        catch (Exception ex)
        {
            Log($"WARNING: configuration file could not be read ({ex.GetType().Name}); using built-in defaults.");
        }

        if (!loaded)
        {
            Log($"No configuration file found next to the installer in {ExecutableDirectory}; using built-in defaults.");
            if (JsonNode.Parse(GetDefaultAppSettings()) is JsonObject defaults)
            {
                MergeJson(config, defaults);
            }
        }

        // appsettings.local.json is untracked, so a technician can drop their
        // organization's enrollment key next to a published agent without
        // editing (or committing) the shipped appsettings.json.
        foreach (string overridePath in LocalOverridePaths(options))
        {
            try
            {
                if (!File.Exists(overridePath)) continue;
                if (JsonNode.Parse(File.ReadAllText(overridePath)) is JsonObject local)
                {
                    MergeJson(config, local);
                    Log($"Applied local configuration override from {overridePath}.");
                }
            }
            catch (Exception ex)
            {
                Log($"WARNING: local configuration override {overridePath} could not be read ({ex.GetType().Name}).");
            }
        }

        string? filenameKey = ExtractEnrollmentKeyFromFilename();
        if (!string.IsNullOrWhiteSpace(filenameKey))
        {
            if (config["ScriptRunner"] is not JsonObject sr)
            {
                sr = new JsonObject();
                config["ScriptRunner"] = sr;
            }
            sr["EnrollmentKey"] = filenameKey;
            Log("Applied enrollment key from installer filename.");
        }

        return config;
    }

    private static string? ExtractEnrollmentKeyFromFilename()
    {
        try
        {
            string? exePath = Environment.ProcessPath;
            if (string.IsNullOrWhiteSpace(exePath)) return null;
            string name = Path.GetFileNameWithoutExtension(exePath);
            var match = System.Text.RegularExpressions.Regex.Match(name, @"(?:^|[-_])([0-9a-fA-F]{64})(?:$|[-_ \()])");
            return match.Success ? match.Groups[1].Value.ToLowerInvariant() : null;
        }
        catch
        {
            return null;
        }
    }

    private static IEnumerable<string> LocalOverridePaths(InstallOptions options)
    {
        yield return Path.Combine(ExecutableDirectory, "appsettings.local.json");

        if (!string.IsNullOrWhiteSpace(options.ConfigPath))
        {
            string? directory = Path.GetDirectoryName(options.ConfigPath);
            if (!string.IsNullOrWhiteSpace(directory))
            {
                yield return Path.Combine(directory, "appsettings.local.json");
            }
        }
    }

    /// <summary>Recursively overlays <paramref name="source"/> onto <paramref name="target"/>.</summary>
    private static void MergeJson(JsonObject target, JsonObject source)
    {
        foreach (var (key, value) in source)
        {
            if (value is JsonObject sourceChild && target[key] is JsonObject targetChild)
            {
                MergeJson(targetChild, sourceChild);
            }
            else
            {
                target[key] = value?.DeepClone();
            }
        }
    }

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int MessageBox(IntPtr hWnd, string text, string caption, uint type);

    /// <summary>
    /// Surfaces a fatal configuration error on an interactive double-click
    /// install. Unattended installs only log, so a modal window can never block
    /// automation.
    /// </summary>
    private static void ShowErrorDialog(string message, bool interactive)
    {
        if (!interactive) return;

        try
        {
            MessageBox(
                IntPtr.Zero,
                $"{message}{Environment.NewLine}{Environment.NewLine}Details: {GetLogPath()}",
                "ScriptRunner Agent installation failed",
                0x00000010 /* MB_ICONERROR | MB_OK */);
        }
        catch
        {
            // A missing dialog must never crash the installer.
        }
    }

    private static string? GetString(JsonObject config, string name) =>
        config["ScriptRunner"]?[name]?.GetValue<string>();

    private static JsonObject LoadOrCreateIdentity(string identityFile)
    {
        try
        {
            if (File.Exists(identityFile) &&
                JsonNode.Parse(File.ReadAllText(identityFile)) is JsonObject existing &&
                Guid.TryParse(existing["device_id"]?.GetValue<string>(), out var deviceId) &&
                deviceId != Guid.Empty &&
                Guid.TryParse(existing["install_id"]?.GetValue<string>(), out var installId) &&
                installId != Guid.Empty)
            {
                return existing;
            }
        }
        catch (Exception ex)
        {
            Log($"WARNING: existing device identity is unreadable ({ex.GetType().Name}); creating a new one.");
        }

        var identity = new JsonObject
        {
            ["device_id"] = Guid.NewGuid().ToString(),
            ["install_id"] = Guid.NewGuid().ToString(),
            ["device_api_key"] = "",
            ["organization_id"] = null,
            ["enrollment_status"] = "enrolling",
            ["created_at"] = DateTimeOffset.UtcNow.ToString("o"),
            ["enrolled_at"] = null
        };
        SaveIdentity(identityFile, identity);
        return identity;
    }

    private static void SaveIdentity(string identityFile, JsonObject identity)
    {
        string tempPath = identityFile + ".tmp";
        File.WriteAllText(tempPath, identity.ToJsonString(new JsonSerializerOptions { WriteIndented = true }));
        File.Move(tempPath, identityFile, overwrite: true);
        RestrictFile(identityFile);
    }

    private static void WriteStatusFile(string statusFile, string state, string? deviceId, string? error)
    {
        try
        {
            var status = new JsonObject
            {
                ["state"] = state,
                ["device_id"] = deviceId,
                ["last_error"] = error,
                ["updated_at"] = DateTimeOffset.UtcNow.ToString("o")
            };
            File.WriteAllText(statusFile, status.ToJsonString(new JsonSerializerOptions { WriteIndented = true }));
        }
        catch (Exception ex)
        {
            Log($"WARNING: could not write enrollment status file ({ex.GetType().Name}).");
        }
    }

    // ---------------------------------------------------------------------
    // Enrollment
    // ---------------------------------------------------------------------

    private static async Task<(bool success, string? deviceId, string? apiKey, string? orgId, string? error, bool fatal)>
        EnrollDirectlyAsync(string baseUrl, string anonKey, string enrollmentKey, string deviceId, string installId)
    {
        try
        {
            using var client = new HttpClient { Timeout = TimeSpan.FromSeconds(25) };
            client.DefaultRequestHeaders.Add("apikey", anonKey);

            string endpoint = $"{baseUrl.TrimEnd('/')}/functions/v1/enroll-device";
            Log($"Sending enrollment request for {Environment.MachineName}.");

            var payload = new
            {
                enrollment_key = enrollmentKey,
                install_id = installId,
                device_id = deviceId,
                hostname = Environment.MachineName,
                operating_system = RuntimeInformation.OSDescription.Trim(),
                agent_version = AgentVersion
            };

            using var response = await client.PostAsJsonAsync(endpoint, payload);
            string responseBody = await response.Content.ReadAsStringAsync();
            Log($"Enrollment HTTP status {(int)response.StatusCode}.");

            if (response.IsSuccessStatusCode)
            {
                var doc = JsonNode.Parse(responseBody);
                string? resDeviceId = doc?["device_id"]?.GetValue<string>() ?? deviceId;
                string? resApiKey = doc?["api_key"]?.GetValue<string>();
                string? resOrgId = doc?["organization_id"]?.GetValue<string>();

                // Never log the response body: it contains the permanent device credential.
                return (true, resDeviceId, resApiKey, resOrgId, null, false);
            }

            string? error = null;
            try
            {
                var doc = JsonNode.Parse(responseBody);
                error = doc?["error"]?.GetValue<string>() ?? doc?["message"]?.GetValue<string>();
            }
            catch
            {
                // Response was not JSON; do not log the raw body in case it echoes a credential.
            }

            // 401/403 mean the credential itself was rejected. 400 covers the
            // validation errors the gateway returns for a malformed or revoked
            // key. Everything else (5xx, timeouts) stays retryable.
            bool fatal = (int)response.StatusCode is 400 or 401 or 403;
            return (false, null, null, null,
                $"HTTP {(int)response.StatusCode}{(string.IsNullOrWhiteSpace(error) ? "" : ": " + error)}",
                fatal);
        }
        catch (Exception ex)
        {
            return (false, null, null, null, $"{ex.GetType().Name}", false);
        }
    }

    private static async Task SendInitialHeartbeatAsync(string baseUrl, string deviceId, string apiKey)
    {
        if (string.IsNullOrEmpty(apiKey)) return;

        try
        {
            using var client = new HttpClient { Timeout = TimeSpan.FromSeconds(15) };

            string authEndpoint = $"{baseUrl.TrimEnd('/')}/functions/v1/device-auth";
            using var authRes = await client.PostAsJsonAsync(authEndpoint, new { device_id = deviceId, api_key = apiKey });
            if (!authRes.IsSuccessStatusCode) return;

            string authBody = await authRes.Content.ReadAsStringAsync();
            string? token = JsonNode.Parse(authBody)?["access_token"]?.GetValue<string>();
            if (string.IsNullOrEmpty(token)) return;

            string gatewayEndpoint = $"{baseUrl.TrimEnd('/')}/functions/v1/agent-gateway";
            client.DefaultRequestHeaders.Authorization =
                new System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", token);

            await client.PostAsJsonAsync(gatewayEndpoint, new
            {
                action = "heartbeat",
                device_id = deviceId,
                hostname = Environment.MachineName,
                agent_version = AgentVersion,
                operating_system = RuntimeInformation.OSDescription.Trim(),
                service_status = "running",
                is_elevated = true
            });
            Log("Initial heartbeat sent.");
        }
        catch (Exception ex)
        {
            Log($"WARNING: initial heartbeat failed ({ex.GetType().Name}); the service will report shortly.");
        }
    }

    // ---------------------------------------------------------------------
    // Service management
    // ---------------------------------------------------------------------

    private static bool RegisterAndStartService(string targetExePath, out string error)
    {
        error = string.Empty;
        try
        {
            Log("Registering the Windows Service.");
            // Service control calls can be slow on machines with real-time
            // antivirus scanning, and a missed create means no service at all.
            RunCommandTimed("sc.exe", $"stop {ServiceName}", 20000);
            Thread.Sleep(400);
            RunCommandTimed("sc.exe", $"delete {ServiceName}", 20000);
            Thread.Sleep(500);

            string binPath = $"\"{targetExePath}\" --service";
            int createExit = RunCommandTimed(
                "sc.exe",
                $"create {ServiceName} binPath= \"{binPath}\" start= auto DisplayName= \"ScriptRunner Authorized Agent\" obj= LocalSystem",
                30000);
            Log($"Service creation exit code: {createExit}.");
            if (createExit != 0)
            {
                error = $"sc.exe create exited with {createExit}";
                return false;
            }

            RunCommandTimed(
                "sc.exe",
                $"description {ServiceName} \"Authorized corporate background execution agent for remote PowerShell administration.\"",
                15000);
            RunCommandTimed(
                "sc.exe",
                $"failure {ServiceName} reset= 86400 actions= restart/5000/restart/10000/restart/30000",
                15000);

            int startExit = RunCommandTimed("sc.exe", $"start {ServiceName}", 30000);
            Log($"Service start exit code: {startExit}.");

            // sc.exe returns 1056 when the service is already running.
            for (int attempt = 0; attempt < 10; attempt++)
            {
                string query = RunCommandWithOutput("sc.exe", $"query {ServiceName}", 5000);
                if (query.Contains("RUNNING", StringComparison.OrdinalIgnoreCase))
                {
                    // A previous unelevated run may have left the fallback HKCU
                    // Run entry behind. The service supersedes it, and the Run
                    // value would otherwise start a second, unelevated agent at
                    // every logon.
                    RunCommandTimed(
                        "reg.exe",
                        "delete \"HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run\" /v ScriptRunnerAgent /f",
                        4000);
                    return true;
                }
                Thread.Sleep(800);
            }

            error = "service did not reach the RUNNING state";
            return false;
        }
        catch (Exception ex)
        {
            error = ex.GetType().Name;
            return false;
        }
    }

    private static void StartBackgroundWorkerFallback(string targetExePath)
    {
        try
        {
            RunCommandTimed(
                "reg.exe",
                $"add \"HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run\" /v ScriptRunnerAgent /t REG_SZ /d \"\\\"{targetExePath}\\\" --worker\" /f",
                5000);
            Log("Registered auto-start in HKCU Run key.");
        }
        catch (Exception ex)
        {
            Log($"WARNING: could not register HKCU Run key ({ex.GetType().Name}).");
        }

        try
        {
            var psi = new ProcessStartInfo
            {
                FileName = targetExePath,
                Arguments = "--worker",
                UseShellExecute = false,
                CreateNoWindow = true,
                WindowStyle = ProcessWindowStyle.Hidden,
            };
            Process.Start(psi);
            Log("Background worker process started.");
        }
        catch (Exception ex)
        {
            Log($"WARNING: could not start background worker ({ex.GetType().Name}).");
        }
    }

    private static int RunCommandTimed(string fileName, string arguments, int timeoutMs)
    {
        try
        {
            using var proc = new Process
            {
                StartInfo = new ProcessStartInfo
                {
                    FileName = fileName,
                    Arguments = arguments,
                    CreateNoWindow = true,
                    UseShellExecute = false,
                    WindowStyle = ProcessWindowStyle.Hidden
                }
            };
            proc.Start();
            if (!proc.WaitForExit(timeoutMs))
            {
                try { proc.Kill(); } catch { }
                Log($"Process '{fileName}' timed out after {timeoutMs} ms.");
                return -1;
            }
            return proc.ExitCode;
        }
        catch (Exception ex)
        {
            Log($"Process '{fileName}' failed to run ({ex.GetType().Name}).");
            return -1;
        }
    }

    private static string RunCommandWithOutput(string fileName, string arguments, int timeoutMs)
    {
        try
        {
            using var proc = new Process
            {
                StartInfo = new ProcessStartInfo
                {
                    FileName = fileName,
                    Arguments = arguments,
                    CreateNoWindow = true,
                    UseShellExecute = false,
                    RedirectStandardOutput = true,
                    WindowStyle = ProcessWindowStyle.Hidden
                }
            };
            proc.Start();
            var outputTask = proc.StandardOutput.ReadToEndAsync();
            if (!proc.WaitForExit(timeoutMs))
            {
                try { proc.Kill(); } catch { }
                return string.Empty;
            }
            return outputTask.GetAwaiter().GetResult();
        }
        catch (Exception ex)
        {
            Log($"Process '{fileName}' failed to run ({ex.GetType().Name}).");
            return string.Empty;
        }
    }

    // ---------------------------------------------------------------------
    // Filesystem ACLs
    // ---------------------------------------------------------------------

    private static void RestrictDirectory(string path)
    {
        try
        {
            var security = new DirectorySecurity();
            security.SetAccessRuleProtection(isProtected: true, preserveInheritance: false);
            const InheritanceFlags inherit = InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit;
            security.AddAccessRule(new FileSystemAccessRule(
                new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null),
                FileSystemRights.FullControl, inherit, PropagationFlags.None, AccessControlType.Allow));
            security.AddAccessRule(new FileSystemAccessRule(
                new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null),
                FileSystemRights.FullControl, inherit, PropagationFlags.None, AccessControlType.Allow));
            new DirectoryInfo(path).SetAccessControl(security);
        }
        catch (Exception ex)
        {
            Log($"WARNING: could not restrict permissions on {path} ({ex.GetType().Name}).");
        }
    }

    private static void RestrictFile(string path)
    {
        try
        {
            var security = new FileSecurity();
            security.SetAccessRuleProtection(isProtected: true, preserveInheritance: false);
            security.AddAccessRule(new FileSystemAccessRule(
                new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null),
                FileSystemRights.FullControl, AccessControlType.Allow));
            security.AddAccessRule(new FileSystemAccessRule(
                new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null),
                FileSystemRights.FullControl, AccessControlType.Allow));
            new FileInfo(path).SetAccessControl(security);
        }
        catch (Exception ex)
        {
            Log($"WARNING: could not restrict permissions on {path} ({ex.GetType().Name}).");
        }
    }

    private static void TryDelete(string path)
    {
        try
        {
            if (File.Exists(path)) File.Delete(path);
        }
        catch
        {
            // Best effort.
        }
    }

    private static void TryDeleteDirectory(string path, string description)
    {
        try
        {
            if (Directory.Exists(path))
            {
                Directory.Delete(path, recursive: true);
                Log($"Removed {description}: {path}.");
            }
        }
        catch (Exception ex)
        {
            Log($"WARNING: could not remove {description} {path} ({ex.GetType().Name}).");
        }
    }

    public static string GetDefaultAppSettings()
    {
        return @"{
  ""ScriptRunner"": {
    ""SupabaseUrl"": """ + DefaultVercelUrl + @""",
    ""SupabaseAnonKey"": """ + DefaultAnonKey + @""",
    ""EnrollmentKey"": """ + DefaultEnrollmentKey + @""",
    ""DeviceId"": """",
    ""DeviceApiKey"": """",
    ""PollIntervalSeconds"": 2,
    ""MaxBackoffSeconds"": 30,
    ""HeartbeatIntervalSeconds"": 15,
    ""LocalStateDirectory"": """",
    ""PowerShellPath"": """",
    ""WorkingDirectory"": """",
    ""MaxStdoutBytes"": 65536,
    ""MaxStderrBytes"": 16384,
    ""EnableRemoteTerminal"": true,
    ""TerminalClaimIntervalSeconds"": 1,
    ""TerminalCommandTimeoutSeconds"": 300,
    ""MaxTerminalCommandOutputChars"": 262144,
    ""TerminalOutputBatchChars"": 4096,
    ""EnableRmm"": true,
    ""EventLogs"": [""Application"", ""System""],
    ""EnableSecurityEventLog"": false,
    ""MinimumEventLevel"": 3,
    ""MaxEventsPerScan"": 200,
    ""MaxPackageDownloadBytes"": 4294967296,
    ""RequirePackageSignature"": false,
    ""DeploymentWorkingDirectory"": """",
    ""RmmStateDirectory"": """"
  },
  ""Logging"": {
    ""LogLevel"": {
      ""Default"": ""Information"",
      ""Microsoft.Hosting.Lifetime"": ""Information"",
      ""System.Net.Http.HttpClient"": ""Warning""
    }
  }
}";
    }
}
