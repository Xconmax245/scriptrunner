using System;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Hosting.WindowsServices;
using Microsoft.Extensions.Logging;
using ScriptRunnerAgent.Configuration;
using ScriptRunnerAgent.Deployment;
using ScriptRunnerAgent.Installer;
using ScriptRunnerAgent.Inventory;
using ScriptRunnerAgent.Monitoring;
using ScriptRunnerAgent.Models;
using ScriptRunnerAgent.Services;
using ScriptRunnerAgent.Worker;

namespace ScriptRunnerAgent;

internal static class Program
{
    private static async Task<int> Main(string[] args)
    {
        bool isServiceMode = args.Contains("--service", StringComparer.OrdinalIgnoreCase) ||
                             WindowsServiceHelpers.IsWindowsService();
        bool isWorkerMode = args.Contains("--worker", StringComparer.OrdinalIgnoreCase) ||
                            args.Contains("--console", StringComparer.OrdinalIgnoreCase);

        // Running under the Windows Service Control Manager must never be
        // treated as an interactive installation.
        if (isServiceMode || isWorkerMode)
        {
            return await RunAgentAsync(args, isServiceMode);
        }

        bool isUninstall = HasAny(args, "--uninstall", "/uninstall", "/x", "/remove", "--remove");

        // No arguments means a double-click of ScriptRunnerSetup.exe. That must
        // be a fully silent installation: no wizard, no progress window.
        bool isInstall = !isUninstall && (args.Length == 0 || HasAny(
            args, "--silent-install", "--quiet", "/quiet", "/silent", "/s", "/qn"));

        if (!isUninstall && !isInstall)
        {
            AgentInstaller.Log("No supported command was supplied. Use /quiet, /silent or /uninstall.");
            return AgentInstaller.ExitCodes.InvalidCommandLine;
        }

        // Preserve normal Windows UAC: request elevation and propagate the exit
        // code from the elevated process. Never bypass security.
        if (!AgentInstaller.IsAdministrator())
        {
            if (AgentInstaller.TryRelaunchElevated(args, out int elevatedExitCode))
            {
                return elevatedExitCode;
            }
            return AgentInstaller.ExitCodes.AccessDenied;
        }

        if (isUninstall)
        {
            bool keepState = HasAny(args, "--keepstate", "/keepstate", "/keepsource");
            int code = AgentInstaller.Uninstall(keepState);
            AgentInstaller.Log($"Uninstall process exiting with code {code}.");
            return code;
        }

        var options = ParseInstallOptions(args);
        int exitCode = await AgentInstaller.InstallAsync(options);
        AgentInstaller.Log($"Install process exiting with code {exitCode}.");
        return exitCode;
    }

    private static async Task<int> RunAgentAsync(string[] args, bool isServiceMode)
    {
        const string MutexName = @"Global\ScriptRunnerAgent_SingleInstance_Mutex";
        using var singleInstanceMutex = new Mutex(initiallyOwned: true, MutexName, out bool isOnlyInstance);
        if (!isOnlyInstance && !isServiceMode)
        {
            return 0;
        }

        // A single-file publish runs from a temporary extraction folder, so the
        // process base directory is not where the installer wrote appsettings.json.
        // Bind the configuration to the executable's own directory explicitly;
        // otherwise the service starts with no endpoint and no enrollment key.
        string executableDirectory = AgentInstaller.ExecutableDirectory;

        var builder = Host.CreateDefaultBuilder(args)
            .UseContentRoot(executableDirectory)
            .ConfigureAppConfiguration((_, config) =>
            {
                config.AddJsonFile(
                    Path.Combine(executableDirectory, "appsettings.json"), optional: true, reloadOnChange: false);
                config.AddJsonFile(
                    Path.Combine(executableDirectory, "appsettings.local.json"), optional: true, reloadOnChange: false);
                config.AddEnvironmentVariables();
            })
            .UseWindowsService(options =>
            {
                options.ServiceName = "ScriptRunnerAgent";
            })
            .ConfigureServices((hostContext, services) =>
            {
                services.Configure<AgentOptions>(
                    hostContext.Configuration.GetSection(AgentOptions.SectionName));

                services.AddHttpClient<ISupabaseApiClient, SupabaseApiClient>(client =>
                {
                    client.Timeout = TimeSpan.FromSeconds(90);
                });

                services.AddSingleton<IDeviceIdentityStore, DeviceIdentityStore>();
                services.AddSingleton<EnrollmentService>();
                services.AddSingleton<IJobExecutionEngine, JobExecutionEngine>();
                services.AddSingleton<IStatePersistenceManager, StatePersistenceManager>();

                services.AddSingleton<AgentRuntimeState>();
                services.AddSingleton<InventoryCache>();
                services.AddSingleton<HardwareInventoryCollector>();
                services.AddSingleton<OperatingSystemInventoryCollector>();
                services.AddSingleton<NetworkInventoryCollector>();
                services.AddSingleton<SoftwareInventoryCollector>();
                services.AddSingleton<SystemMetricsCollector>();
                services.AddSingleton<RmmStateStore>();
                services.AddSingleton<EventLogScanner>();
                services.AddSingleton<MonitorRunner>();
                services.AddSingleton<SoftwareDeploymentExecutor>();

                services.AddHostedService<AgentWorkerService>();
                services.AddHostedService<TerminalWorkerService>();
                services.AddHostedService<RmmWorkerService>();
            })
            .ConfigureLogging(logging =>
            {
                logging.ClearProviders();
                logging.AddConsole();

                if (WindowsServiceHelpers.IsWindowsService())
                {
                    logging.AddEventLog(settings =>
                    {
                        settings.SourceName = "ScriptRunnerAgent";
                    });
                }

                logging.SetMinimumLevel(LogLevel.Information);
            });

        var host = builder.Build();
        await host.RunAsync();
        return 0;
    }

    private static AgentInstaller.InstallOptions ParseInstallOptions(string[] args)
    {
        string installDir = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "ScriptRunnerAgent");
        string stateDir = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData),
            "ScriptRunnerAgent", "state");

        string? configPath = GetOptionValue(args, "/config", "--config", "/CONFIG");
        bool preserveIdentity = !HasAny(args, "--freshidentity", "/freshidentity", "/fresh", "--fresh");

        string? customInstallDir = GetOptionValue(args, "/installdir", "--installdir", "/INSTALLDIR");
        if (!string.IsNullOrWhiteSpace(customInstallDir))
        {
            installDir = Environment.ExpandEnvironmentVariables(customInstallDir);
        }

        string? customStateDir = GetOptionValue(args, "/statedir", "--statedir", "/STATEDIR");
        if (!string.IsNullOrWhiteSpace(customStateDir))
        {
            stateDir = Environment.ExpandEnvironmentVariables(customStateDir);
        }

        return new AgentInstaller.InstallOptions
        {
            InstallDirectory = installDir,
            StateDirectory = stateDir,
            ConfigPath = string.IsNullOrWhiteSpace(configPath) ? null : configPath,
            PreserveIdentity = preserveIdentity,
            NoRestart = HasAny(args, "/norestart", "--norestart"),
            // No switches means a double-click: a failure dialog is expected.
            Interactive = args.Length == 0
        };
    }

    private static bool HasAny(string[] args, params string[] names) =>
        args.Any(arg => names.Contains(arg, StringComparer.OrdinalIgnoreCase));

    private static string? GetOptionValue(string[] args, params string[] names)
    {
        foreach (var arg in args)
        {
            foreach (var name in names)
            {
                if (arg.StartsWith(name + "=", StringComparison.OrdinalIgnoreCase))
                {
                    return arg[(name.Length + 1)..].Trim('"');
                }
            }
        }
        return null;
    }
}
