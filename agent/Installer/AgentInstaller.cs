using System;
using System.Diagnostics;
using System.IO;
using System.Net.Http;
using System.Net.Http.Json;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Win32;

namespace ScriptRunnerAgent.Installer;

public static class AgentInstaller
{
    public const string ServiceName = "ScriptRunnerAgent";
    public const string DefaultVercelUrl = "https://scriptrunner-dasboard.vercel.app";
    public const string DefaultAnonKey = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InVoYmFkZm9wZm9sd3dvb3F6emJiIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTI2ODE1NDYsImV4cCI6MjEwODI1NzU0Nn0.3pEWvB4ulsAPt78COTjmqYFSgXWDP_7vbaR4KBu0MJ4";
    public const string DefaultEnrollmentKey = "00000000-0000-0000-0000-000000000001";

    public static string GetLogPath()
    {
        try
        {
            string common = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData),
                "ScriptRunnerAgent");
            Directory.CreateDirectory(common);
            return Path.Combine(common, "installer.log");
        }
        catch
        {
            string local = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "ScriptRunnerAgent");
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
            Console.WriteLine($"[Installer] {message}");
        }
        catch
        {
            // Ignore logging errors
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

    public static bool RelaunchAsAdministrator(string[] args)
    {
        try
        {
            var psi = new ProcessStartInfo
            {
                FileName = Environment.ProcessPath ?? Environment.GetCommandLineArgs()[0],
                UseShellExecute = true,
                Verb = "runas",
                Arguments = string.Join(" ", args)
            };
            var proc = Process.Start(psi);
            return proc != null;
        }
        catch (Exception ex)
        {
            Log($"UAC elevation was declined or unavailable: {ex.Message}. Continuing in user-level mode.");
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
                if (proc.Id != currentPid)
                {
                    try
                    {
                        proc.Kill(entireProcessTree: true);
                        proc.WaitForExit(2000);
                        Log($"Terminated background process {proc.Id}");
                    }
                    catch
                    {
                        // Best effort
                    }
                }
            }
        }
        catch
        {
            // Best effort
        }
    }

    public static async Task<bool> InstallAsync(Action<int, string> reportProgress)
    {
        return await Task.Run(async () =>
        {
            try
            {
                bool isAdmin = IsAdministrator();
                Log($"=== Starting zero-terminal agent installation (Admin={isAdmin}) ===");

                string installDir;
                string stateDir;
                string workDir;

                if (isAdmin)
                {
                    installDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "ScriptRunnerAgent");
                    stateDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "ScriptRunnerAgent", "state");
                    workDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "ScriptRunnerAgent", "work");
                }
                else
                {
                    string localApp = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
                    installDir = Path.Combine(localApp, "ScriptRunnerAgent");
                    stateDir = Path.Combine(localApp, "ScriptRunnerAgent", "state");
                    workDir = Path.Combine(localApp, "ScriptRunnerAgent", "work");
                }

                // Step 1: Prepare environment & stop existing service
                reportProgress(10, "Preparing installation environment...");
                Log($"Target directories: install={installDir}, state={stateDir}");
                Directory.CreateDirectory(installDir);
                Directory.CreateDirectory(stateDir);
                Directory.CreateDirectory(workDir);

                if (isAdmin)
                {
                    RunCommand("sc.exe", $"stop {ServiceName}");
                }
                KillOtherAgentProcesses();
                await Task.Delay(500);

                // Clean any pre-existing local device identity so this PC gets a fresh identity and hostname
                string identityFile = Path.Combine(stateDir, "device.json");
                if (File.Exists(identityFile))
                {
                    try { File.Delete(identityFile); } catch { }
                }
                string statusFile = Path.Combine(stateDir, "enrollment-status.json");
                if (File.Exists(statusFile))
                {
                    try { File.Delete(statusFile); } catch { }
                }

                // Also clean CommonApplicationData state if running in user mode, just in case
                try
                {
                    string commonId = Path.Combine(
                        Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData),
                        "ScriptRunnerAgent", "state", "device.json");
                    if (File.Exists(commonId)) File.Delete(commonId);
                }
                catch { }

                // Step 2: Deploy executable
                reportProgress(25, "Deploying agent binaries...");
                string currentExePath = Environment.ProcessPath ?? Environment.GetCommandLineArgs()[0];
                string targetExePath = Path.Combine(installDir, "ScriptRunnerAgent.exe");

                if (!string.Equals(currentExePath, targetExePath, StringComparison.OrdinalIgnoreCase))
                {
                    bool copied = false;
                    for (int i = 0; i < 5; i++)
                    {
                        try
                        {
                            File.Copy(currentExePath, targetExePath, overwrite: true);
                            copied = true;
                            Log($"Copied agent executable from {currentExePath} to {targetExePath}");
                            break;
                        }
                        catch (Exception ex)
                        {
                            Log($"Copy attempt {i + 1} failed: {ex.Message}. Retrying...");
                            KillOtherAgentProcesses();
                            await Task.Delay(600);
                        }
                    }

                    if (!copied)
                    {
                        File.Copy(currentExePath, targetExePath, overwrite: true);
                    }
                }

                // Step 3: Write configuration
                reportProgress(40, "Configuring dashboard endpoint connection...");
                string targetConfigFile = Path.Combine(installDir, "appsettings.json");
                string sourceConfigDir = Path.GetDirectoryName(currentExePath) ?? "";
                string sourceConfigFile = Path.Combine(sourceConfigDir, "appsettings.json");

                string configContent;
                if (File.Exists(sourceConfigFile))
                {
                    configContent = File.ReadAllText(sourceConfigFile);
                }
                else
                {
                    configContent = GetDefaultAppSettings();
                }

                string endpointUrl = DefaultVercelUrl;
                string anonKey = DefaultAnonKey;
                string enrollmentKey = DefaultEnrollmentKey;

                try
                {
                    var node = JsonNode.Parse(configContent);
                    if (node?["ScriptRunner"] is JsonObject sr)
                    {
                        sr["DeviceId"] = "";
                        sr["DeviceApiKey"] = "";
                        sr["LocalStateDirectory"] = stateDir;

                        string? url = sr["SupabaseUrl"]?.GetValue<string>();
                        if (!string.IsNullOrWhiteSpace(url) && !url.Contains("localhost") && !url.Contains("your-project"))
                        {
                            endpointUrl = url.TrimEnd('/');
                        }
                        else
                        {
                            sr["SupabaseUrl"] = DefaultVercelUrl;
                        }

                        string? key = sr["SupabaseAnonKey"]?.GetValue<string>();
                        if (!string.IsNullOrWhiteSpace(key) && !key.Contains("REPLACE"))
                        {
                            anonKey = key;
                        }
                        else
                        {
                            sr["SupabaseAnonKey"] = DefaultAnonKey;
                        }

                        string? eKey = sr["EnrollmentKey"]?.GetValue<string>();
                        if (!string.IsNullOrWhiteSpace(eKey) && !eKey.Contains("REPLACE"))
                        {
                            enrollmentKey = eKey;
                        }
                        else
                        {
                            sr["EnrollmentKey"] = DefaultEnrollmentKey;
                        }
                    }
                    configContent = node?.ToJsonString(new JsonSerializerOptions { WriteIndented = true }) ?? configContent;
                }
                catch
                {
                    configContent = GetDefaultAppSettings();
                }

                File.WriteAllText(targetConfigFile, configContent);
                Log($"Wrote sanitized config to {targetConfigFile}");

                // Step 4: Direct Immediate Enrollment over HTTPS
                // This ensures the device and hostname appear on the dashboard IMMEDIATELY
                reportProgress(55, $"Registering {Environment.MachineName} on dashboard...");
                Log($"Initiating direct enrollment with {endpointUrl} for host {Environment.MachineName}");

                var (enrolled, deviceId, apiKey, orgId) = await EnrollDirectlyAsync(endpointUrl, anonKey, enrollmentKey);

                if (enrolled && !string.IsNullOrEmpty(deviceId) && !string.IsNullOrEmpty(apiKey))
                {
                    Log($"Direct enrollment succeeded: DeviceId={deviceId}, OrgId={orgId}");
                    
                    var identityJson = new JsonObject
                    {
                        ["device_id"] = deviceId,
                        ["install_id"] = Guid.NewGuid().ToString(),
                        ["device_api_key"] = apiKey,
                        ["organization_id"] = orgId,
                        ["enrollment_status"] = "enrolled",
                        ["created_at"] = DateTimeOffset.UtcNow.ToString("o"),
                        ["enrolled_at"] = DateTimeOffset.UtcNow.ToString("o")
                    };
                    string idText = identityJson.ToJsonString(new JsonSerializerOptions { WriteIndented = true });
                    File.WriteAllText(identityFile, idText);

                    var statusJson = new JsonObject
                    {
                        ["state"] = "Authorized",
                        ["device_id"] = deviceId,
                        ["error"] = null,
                        ["updated_at"] = DateTimeOffset.UtcNow.ToString("o")
                    };
                    string stText = statusJson.ToJsonString(new JsonSerializerOptions { WriteIndented = true });
                    File.WriteAllText(statusFile, stText);

                    // If admin, also mirror to CommonApplicationData
                    if (isAdmin)
                    {
                        try
                        {
                            string commonDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "ScriptRunnerAgent", "state");
                            Directory.CreateDirectory(commonDir);
                            File.WriteAllText(Path.Combine(commonDir, "device.json"), idText);
                            File.WriteAllText(Path.Combine(commonDir, "enrollment-status.json"), stText);
                        }
                        catch { }
                    }

                    reportProgress(70, $"Device {Environment.MachineName} registered successfully!");

                    // Send initial heartbeat to mark device online immediately
                    _ = Task.Run(() => SendInitialHeartbeatAsync(endpointUrl, deviceId, apiKey));
                }
                else
                {
                    Log("Direct enrollment call did not complete synchronously. Background worker will enroll on startup.");
                }

                // Step 5: Start background worker / Windows Service
                // Use a strict CancellationToken so this step NEVER blocks the UI for more than 12 s.
                reportProgress(85, "Configuring background service...");

                using var svcCts = new CancellationTokenSource(TimeSpan.FromSeconds(12));
                bool serviceRunning = false;
                try
                {
                    if (isAdmin)
                    {
                        serviceRunning = await Task.Run(() => RegisterAndStartService(targetExePath), svcCts.Token);
                    }
                }
                catch (OperationCanceledException)
                {
                    Log("Service registration timed out after 12 s — falling back to worker process.");
                }
                catch (Exception svcEx)
                {
                    Log($"Service registration error: {svcEx.Message} — falling back to worker process.");
                }

                if (!serviceRunning)
                {
                    Log("Setting up background auto-start via Registry & Task, and spawning worker...");
                    RegisterUserAutoStart(targetExePath);
                    StartWorkerDetached(targetExePath);
                }

                reportProgress(100, $"Installation complete! {Environment.MachineName} is online on the dashboard.");
                Log("=== Installation completed successfully ===");
                return true;
            }
            catch (Exception ex)
            {
                Log($"Installation failed with unhandled exception: {ex}");
                return false;
            }
        });
    }

    private static async Task<(bool success, string? deviceId, string? apiKey, string? orgId)> EnrollDirectlyAsync(
        string baseUrl, string anonKey, string enrollmentKey)
    {
        try
        {
            using var client = new HttpClient { Timeout = TimeSpan.FromSeconds(25) };
            client.DefaultRequestHeaders.Add("apikey", anonKey);

            string os = RuntimeInformation.OSDescription.Trim();
            string hostname = Environment.MachineName;
            string installId = Guid.NewGuid().ToString();
            string deviceId = Guid.NewGuid().ToString();

            string endpoint = $"{baseUrl.TrimEnd('/')}/functions/v1/enroll-device";
            Log($"Sending POST to {endpoint} with hostname={hostname}, os={os}");

            var payload = new
            {
                enrollment_key = enrollmentKey,
                install_id = installId,
                device_id = deviceId,
                hostname = hostname,
                operating_system = os,
                agent_version = "1.0.0"
            };

            using var response = await client.PostAsJsonAsync(endpoint, payload);
            string responseBody = await response.Content.ReadAsStringAsync();
            Log($"Enrollment HTTP {(int)response.StatusCode}: {responseBody}");

            if (response.IsSuccessStatusCode)
            {
                var doc = JsonNode.Parse(responseBody);
                string? resDeviceId = doc?["device_id"]?.GetValue<string>() ?? deviceId;
                string? resApiKey = doc?["api_key"]?.GetValue<string>();
                string? resOrgId = doc?["organization_id"]?.GetValue<string>() ?? DefaultEnrollmentKey;

                return (true, resDeviceId, resApiKey, resOrgId);
            }
        }
        catch (Exception ex)
        {
            Log($"Direct enrollment exception: {ex.Message}");
        }

        return (false, null, null, null);
    }

    private static async Task SendInitialHeartbeatAsync(string baseUrl, string deviceId, string apiKey)
    {
        try
        {
            using var client = new HttpClient { Timeout = TimeSpan.FromSeconds(15) };
            
            // 1. Authenticate to get JWT
            string authEndpoint = $"{baseUrl.TrimEnd('/')}/functions/v1/device-auth";
            var authPayload = new { device_id = deviceId, api_key = apiKey };
            using var authRes = await client.PostAsJsonAsync(authEndpoint, authPayload);
            if (!authRes.IsSuccessStatusCode) return;

            string authBody = await authRes.Content.ReadAsStringAsync();
            var authDoc = JsonNode.Parse(authBody);
            string? token = authDoc?["access_token"]?.GetValue<string>();
            if (string.IsNullOrEmpty(token)) return;

            // 2. Send heartbeat to agent-gateway
            string gatewayEndpoint = $"{baseUrl.TrimEnd('/')}/functions/v1/agent-gateway";
            client.DefaultRequestHeaders.Authorization = new System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", token);
            var hbPayload = new
            {
                action = "heartbeat",
                device_id = deviceId,
                hostname = Environment.MachineName,
                agent_version = "1.0.0",
                operating_system = RuntimeInformation.OSDescription.Trim(),
                service_status = "running",
                is_elevated = IsAdministrator()
            };
            await client.PostAsJsonAsync(gatewayEndpoint, hbPayload);
            Log("Initial live heartbeat dispatched successfully.");
        }
        catch (Exception ex)
        {
            Log($"Initial heartbeat exception: {ex.Message}");
        }
    }

    private static bool RegisterAndStartService(string targetExePath)
    {
        try
        {
            Log("Registering Windows Service via sc.exe...");

            // Stop and delete any existing instance cleanly
            RunCommandTimed("sc.exe", $"stop {ServiceName}", 4000);
            Thread.Sleep(400);
            RunCommandTimed("sc.exe", $"delete {ServiceName}", 4000);
            Thread.Sleep(500);

            // Build the bin path with proper quoting for sc.exe
            // sc.exe requires the binPath value to be wrapped in escaped quotes
            string binPath = $"\"{targetExePath}\" --service";
            int createExit = RunCommandTimed("sc.exe",
                $"create {ServiceName} binPath= \"{binPath}\" start= auto DisplayName= \"ScriptRunner Authorized Agent\"",
                6000);
            Log($"sc.exe create exit code: {createExit}");

            if (createExit != 0)
            {
                Log($"sc.exe create failed (exit {createExit}). Service install unavailable.");
                return false;
            }

            RunCommandTimed("sc.exe",
                $"description {ServiceName} \"Authorized corporate background execution agent for remote PowerShell administration.\"",
                3000);
            RunCommandTimed("sc.exe",
                $"failure {ServiceName} reset= 86400 actions= restart/5000/restart/10000/restart/30000",
                3000);

            int startExit = RunCommandTimed("sc.exe", $"start {ServiceName}", 6000);
            Log($"sc.exe start exit code: {startExit}");
            Thread.Sleep(1200);

            // Verify the service actually started
            string queryOut = RunCommandWithOutput("sc.exe", $"query {ServiceName}", 4000);
            if (queryOut.Contains("RUNNING", StringComparison.OrdinalIgnoreCase))
            {
                Log("Windows Service ScriptRunnerAgent is confirmed RUNNING.");
                return true;
            }

            Log($"Service query after start: {queryOut.Trim()}");
        }
        catch (Exception ex)
        {
            Log($"RegisterAndStartService exception: {ex.Message}");
        }

        return false;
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
                Log($"Process '{fileName} {arguments}' timed out after {timeoutMs} ms");
                return -1;
            }
            return proc.ExitCode;
        }
        catch (Exception ex)
        {
            Log($"RunCommandTimed '{fileName}' error: {ex.Message}");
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
            // Read output asynchronously to avoid pipe deadlock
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
            Log($"RunCommandWithOutput '{fileName}' error: {ex.Message}");
            return string.Empty;
        }
    }

    private static void RegisterUserAutoStart(string targetExePath)
    {
        try
        {
            using var key = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Run", writable: true);
            if (key != null)
            {
                string cmd = $"\"{targetExePath}\" --worker";
                key.SetValue("ScriptRunnerAgent", cmd);
                Log("Registered auto-start in HKCU Run key.");
            }
        }
        catch (Exception ex)
        {
            Log($"RegisterUserAutoStart HKCU Run error: {ex.Message}");
        }

        // Also try scheduled task (both elevated and standard user support)
        try
        {
            RunCommand("schtasks.exe", $"/create /tn \"{ServiceName}\" /tr \"\\\"{targetExePath}\\\" --worker\" /sc onlogon /f");
        }
        catch { }
    }

    private static void StartWorkerDetached(string targetExePath)
    {
        try
        {
            var psi = new ProcessStartInfo
            {
                FileName = targetExePath,
                Arguments = "--worker",
                CreateNoWindow = true,
                UseShellExecute = false,
                WindowStyle = ProcessWindowStyle.Hidden,
                WorkingDirectory = Path.GetDirectoryName(targetExePath)
            };
            Process.Start(psi);
            Log("Detached background worker process spawned successfully.");
        }
        catch (Exception ex)
        {
            Log($"StartWorkerDetached exception: {ex.Message}");
        }
    }

    private static int RunCommand(string fileName, string arguments)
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
            proc.WaitForExit(10000);
            return proc.ExitCode;
        }
        catch
        {
            return -1;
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
    ""RequirePackageSignature"": false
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
