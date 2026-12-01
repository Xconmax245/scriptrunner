import crypto from "crypto";
import path from "path";
import os from "os";
import fs from "fs/promises";
import { exec } from "child_process";
import { promisify } from "util";
import { createServiceClient } from "@/lib/supabase/server";

const execAsync = promisify(exec);
const PACKAGE_BUCKET = process.env.PACKAGE_BUCKET || "packages";

/** Bucket that holds installer binaries. */
export const PACKAGE_BUCKET_NAME = PACKAGE_BUCKET;

/**
 * Installers are uploaded straight from the browser to Storage. Serverless
 * request bodies are capped (Vercel rejects anything over ~4.5 MB with HTTP 413
 * FUNCTION_PAYLOAD_TOO_LARGE), so routing the binary through an API route made
 * every real-world installer fail to deploy.
 */
export function isSupportedInstallerFile(fileName: string): boolean {
  const ext = path.extname(fileName || "").toLowerCase();
  return ext === ".msi" || ext === ".exe";
}

export type DeploymentState =
  | "queued"
  | "waiting_for_device"
  | "downloading"
  | "validating"
  | "installing"
  | "verifying"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "reboot_required"
  | "blocked"
  | "expired";

export interface DetectionRule {
  type:
    | "msi_product_code"
    | "registry_value"
    | "file_exists"
    | "file_version"
    | "service_exists"
    | "process_running"
    | "installer_exit_code";
  value?: string;
  path?: string;
  name?: string;
  min_version?: string;
}

export interface DeploymentJobRecord {
  id: string;
  package_id: string;
  package_version_id: string;
  package_name: string;
  package_format: "msi" | "exe" | "msix" | "zip";
  version: string;
  file_name: string;
  file_size_bytes: number;
  sha256: string;
  storage_path: string;
  device_id: string;
  device_hostname?: string;
  organization_id: string;
  operation: "install" | "uninstall" | "repair";
  install_args?: string;
  uninstall_args?: string;
  repair_args?: string;
  detection_rules: DetectionRule | Record<string, unknown>;
  requires_reboot: boolean;
  timeout_seconds: number;
  state: DeploymentState;
  progress: number;
  attempts: number;
  max_attempts: number;
  exit_code?: number | null;
  output?: string | null;
  error_summary?: string | null;
  reboot_required?: boolean;
  download_token?: string;
  requested_by?: string;
  created_at: string;
  started_at?: string | null;
  completed_at?: string | null;
  updated_at: string;
}

/**
 * Extracts metadata and ProductCode from an MSI installer using Windows COM Installer API via PowerShell.
 */
export async function extractMsiMetadata(filePath: string): Promise<{
  productCode?: string;
  productName?: string;
  productVersion?: string;
  manufacturer?: string;
}> {
  if (process.platform !== "win32") return {};
  try {
    const psScript = `
      $path = [System.IO.Path]::GetFullPath("${filePath.replace(/\\/g, "\\\\")}")
      try {
        $com = New-Object -ComObject WindowsInstaller.Installer
        $db = $com.GetType().InvokeMember("OpenDatabase", "InvokeMethod", $null, $com, @($path, 0))
        $view = $db.GetType().InvokeMember("OpenView", "InvokeMethod", $null, $db, @("SELECT Property, Value FROM Property"))
        $view.GetType().InvokeMember("Execute", "InvokeMethod", $null, $view, $null)
        $p = @{}
        while ($true) {
          $rec = $view.GetType().InvokeMember("Fetch", "InvokeMethod", $null, $view, $null)
          if ($null -eq $rec) { break }
          $k = $rec.GetType().InvokeMember("StringData", "GetProperty", $null, $rec, @(1))
          $v = $rec.GetType().InvokeMember("StringData", "GetProperty", $null, $rec, @(2))
          $p[$k] = $v
        }
        [ordered]@{
          productCode = $p["ProductCode"]
          productName = $p["ProductName"]
          productVersion = $p["ProductVersion"]
          manufacturer = $p["Manufacturer"]
        } | ConvertTo-Json -Compress
      } catch {
        "{}"
      }
    `;

    const tmpPs = path.join(os.tmpdir(), `msi_inspect_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.ps1`);
    await fs.writeFile(tmpPs, psScript, "utf8");
    try {
      const { stdout } = await execAsync(`powershell.exe -NoProfile -ExecutionPolicy Bypass -File "${tmpPs}"`, {
        timeout: 10000,
        windowsHide: true,
      });
      return JSON.parse(stdout.trim() || "{}");
    } finally {
      await fs.unlink(tmpPs).catch(() => {});
    }
  } catch (err) {
    console.warn("Failed to inspect MSI with COM object:", err);
    return {};
  }
}

/**
 * Extracts version info from an EXE binary.
 */
export async function extractExeMetadata(filePath: string): Promise<{
  productName?: string;
  productVersion?: string;
  companyName?: string;
}> {
  if (process.platform !== "win32") return {};
  try {
    const psScript = `
      $path = [System.IO.Path]::GetFullPath("${filePath.replace(/\\/g, "\\\\")}")
      try {
        $info = [System.Diagnostics.FileVersionInfo]::GetVersionInfo($path)
        [ordered]@{
          productName = if ($info.ProductName) { $info.ProductName } else { $info.FileDescription }
          productVersion = if ($info.ProductVersion) { $info.ProductVersion } else { $info.FileVersion }
          companyName = $info.CompanyName
        } | ConvertTo-Json -Compress
      } catch {
        "{}"
      }
    `;

    const tmpPs = path.join(os.tmpdir(), `exe_inspect_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.ps1`);
    await fs.writeFile(tmpPs, psScript, "utf8");
    try {
      const { stdout } = await execAsync(`powershell.exe -NoProfile -ExecutionPolicy Bypass -File "${tmpPs}"`, {
        timeout: 10000,
        windowsHide: true,
      });
      return JSON.parse(stdout.trim() || "{}");
    } finally {
      await fs.unlink(tmpPs).catch(() => {});
    }
  } catch {
    return {};
  }
}

export interface PublishPackageOptions {
  name?: string;
  version?: string;
  installArgs?: string;
  uninstallArgs?: string;
  detectionRule?: DetectionRule;
  requiresReboot?: boolean;
  timeoutSeconds?: number;
  organizationId?: string;
  adminUserId?: string;
}

export interface StoredPackage {
  packageId: string;
  packageVersionId: string;
  packageName: string;
  packageFormat: "msi" | "exe" | "msix" | "zip";
  version: string;
  fileSizeBytes: number;
  sha256: string;
  storagePath: string;
  installArgs: string;
  uninstallArgs?: string;
  detectionRule: DetectionRule;
  requiresReboot: boolean;
}

/**
 * Creates the signed Storage upload URL the browser posts the installer to.
 * The path is scoped to the caller's organization so a deployment can never
 * reference another tenant's object.
 */
export async function createPackageUploadTarget(
  originalFilename: string,
  organizationId: string
): Promise<{ bucket: string; storagePath: string; token: string; signedUrl: string }> {
  const supabase = createServiceClient();
  const safeFilename = path.basename(originalFilename).replace(/[^a-zA-Z0-9._-]/g, "_");
  // A per-upload folder keeps two uploads of the same filename from
  // overwriting each other.
  const storagePath = `${organizationId}/deployments/${crypto.randomUUID()}/${safeFilename}`;

  const { data, error } = await supabase.storage
    .from(PACKAGE_BUCKET)
    .createSignedUploadUrl(storagePath, { upsert: true });

  if (error || !data) {
    throw new Error(`Could not prepare the installer upload: ${error?.message || "unknown error"}`);
  }

  return { bucket: PACKAGE_BUCKET, storagePath, token: data.token, signedUrl: data.signedUrl };
}

/**
 * Verifies that the browser's direct Storage upload actually landed before any
 * package record or deployment job is created.
 */
export async function assertUploadedPackage(
  storagePath: string,
  organizationId: string,
  fileSizeBytes: number
): Promise<void> {
  if (!storagePath.startsWith(`${organizationId}/`)) {
    throw new Error("The installer upload does not belong to this organization.");
  }

  const slash = storagePath.lastIndexOf("/");
  const folder = storagePath.slice(0, slash);
  const name = storagePath.slice(slash + 1);
  const supabase = createServiceClient();

  const { data, error } = await supabase.storage
    .from(PACKAGE_BUCKET)
    .list(folder, { search: name, limit: 100 });

  if (error) {
    throw new Error(`Could not verify the uploaded installer: ${error.message}`);
  }

  const object = (data ?? []).find((entry) => entry.name === name);
  if (!object) {
    throw new Error("The installer upload did not complete. Please choose the file again.");
  }

  const uploadedSize = Number((object.metadata as { size?: number } | null)?.size ?? 0);
  if (uploadedSize > 0 && fileSizeBytes > 0 && uploadedSize !== fileSizeBytes) {
    throw new Error(
      `The uploaded installer is incomplete (${uploadedSize} of ${fileSizeBytes} bytes). Please upload it again.`
    );
  }
}

export async function storePackageFile(
  fileBuffer: Buffer,
  originalFilename: string,
  options: PublishPackageOptions = {}
): Promise<StoredPackage> {
  const sha256 = crypto.createHash("sha256").update(fileBuffer).digest("hex");
  const ext = path.extname(originalFilename).toLowerCase();
  const format: "msi" | "exe" | "msix" | "zip" =
    ext === ".msi" ? "msi" : ext === ".msix" ? "msix" : ext === ".zip" ? "zip" : "exe";

  let detectedName: string | undefined;
  let detectedVersion: string | undefined;
  // MSI packages are verified by ProductCode when it can be read. Generic EXE
  // packages have no reliable product identifier, so a zero installer exit code
  // is the verification signal instead of a fabricated registry path.
  let autoDetectionRule: DetectionRule = { type: "installer_exit_code" };

  // Write temporary file for Windows metadata extraction if possible
  const tmpFile = path.join(os.tmpdir(), `sr_pkg_${Date.now()}_${path.basename(originalFilename)}`);
  try {
    await fs.writeFile(tmpFile, fileBuffer);
    if (format === "msi") {
      const meta = await extractMsiMetadata(tmpFile);
      detectedName = meta.productName;
      detectedVersion = meta.productVersion;
      if (meta.productCode) {
        autoDetectionRule = {
          type: "msi_product_code",
          value: meta.productCode,
        };
      }
    } else if (format === "exe") {
      const meta = await extractExeMetadata(tmpFile);
      detectedName = meta.productName;
      detectedVersion = meta.productVersion;
    }
  } catch (err) {
    console.warn("Metadata inspection warning:", err);
  } finally {
    await fs.unlink(tmpFile).catch(() => {});
  }

  const baseNameWithoutExt = path.basename(originalFilename, ext);
  const finalName = options.name?.trim() || detectedName?.trim() || baseNameWithoutExt || "Software Package";
  const finalVersion = options.version?.trim() || detectedVersion?.trim() || "1.0.0";

  let finalInstallArgs = options.installArgs?.trim();
  if (!finalInstallArgs) {
    finalInstallArgs = format === "msi" ? "/qn /norestart" : "";
  }

  const finalDetectionRule = options.detectionRule || autoDetectionRule;

  const supabase = createServiceClient();
  const orgId = options.organizationId || "00000000-0000-0000-0000-000000000001";

  // 1. Upsert software_packages record
  const { data: pkgRow, error: pkgErr } = await supabase
    .from("software_packages")
    .upsert(
      {
        organization_id: orgId,
        name: finalName,
        description: `Package for ${finalName}`,
        created_by: options.adminUserId || null,
      },
      { onConflict: "organization_id,name" }
    )
    .select("id")
    .single();

  if (pkgErr || !pkgRow) {
    throw new Error(`Failed to create package record: ${pkgErr?.message || "Unknown error"}`);
  }

  const packageId = pkgRow.id;
  const safeFilename = path.basename(originalFilename).replace(/[^a-zA-Z0-9._-]/g, "_");
  const storagePath = `${orgId}/${packageId}/${finalVersion}/${safeFilename}`;

  // 2. Upload binary to Supabase Storage private bucket
  const { error: uploadErr } = await supabase.storage
    .from(PACKAGE_BUCKET)
    .upload(storagePath, fileBuffer, {
      contentType: "application/octet-stream",
      upsert: true,
    });

  if (uploadErr) {
    throw new Error(`Failed to upload package to storage: ${uploadErr.message}`);
  }

  // 3. Upsert software_package_versions record (auto-approved for admin uploads)
  const packageVersionId = await writePackageVersion({
    packageId,
    organizationId: orgId,
    version: finalVersion,
    format,
    storagePath,
    sha256,
    fileSizeBytes: fileBuffer.length,
    installArgs: finalInstallArgs,
    uninstallArgs: options.uninstallArgs,
    detectionRule: finalDetectionRule,
    requiresReboot: options.requiresReboot || false,
    adminUserId: options.adminUserId,
  });

  return {
    packageId,
    packageVersionId,
    packageName: finalName,
    packageFormat: format,
    version: finalVersion,
    fileSizeBytes: fileBuffer.length,
    sha256,
    storagePath,
    installArgs: finalInstallArgs,
    uninstallArgs: options.uninstallArgs || (format === "msi" ? "/qn /norestart" : undefined),
    detectionRule: finalDetectionRule,
    requiresReboot: options.requiresReboot || false,
  };
}

/**
 * Registers a package version for a binary the browser already uploaded to
 * Storage, so the installer never travels through a size-capped API route.
 */
export async function storePackageFromStorage(
  upload: {
    storagePath: string;
    originalFilename: string;
    fileSizeBytes: number;
    sha256: string;
  },
  options: PublishPackageOptions = {}
): Promise<StoredPackage> {
  const ext = path.extname(upload.originalFilename).toLowerCase();
  const format: "msi" | "exe" =
    ext === ".msi" ? "msi" : "exe";

  const baseNameWithoutExt = path.basename(upload.originalFilename, ext);
  const finalName = options.name?.trim() || baseNameWithoutExt || "Software Package";
  const finalVersion = options.version?.trim() || "1.0.0";
  const finalInstallArgs = options.installArgs?.trim() || (format === "msi" ? "/qn /norestart" : "");
  // The binary is not inspected server-side on this path (it can be large); a
  // zero installer exit code is the generic verification signal for both MSI
  // and EXE packages.
  const finalDetectionRule: DetectionRule = options.detectionRule || { type: "installer_exit_code" };

  const supabase = createServiceClient();
  const orgId = options.organizationId || "00000000-0000-0000-0000-000000000001";

  const { data: pkgRow, error: pkgErr } = await supabase
    .from("software_packages")
    .upsert(
      {
        organization_id: orgId,
        name: finalName,
        description: `Package for ${finalName}`,
        created_by: options.adminUserId || null,
      },
      { onConflict: "organization_id,name" }
    )
    .select("id")
    .single();

  if (pkgErr || !pkgRow) {
    throw new Error(`Failed to create package record: ${pkgErr?.message || "Unknown error"}`);
  }

  const packageVersionId = await writePackageVersion({
    packageId: pkgRow.id,
    organizationId: orgId,
    version: finalVersion,
    format,
    storagePath: upload.storagePath,
    sha256: upload.sha256,
    fileSizeBytes: upload.fileSizeBytes,
    installArgs: finalInstallArgs,
    uninstallArgs: options.uninstallArgs,
    detectionRule: finalDetectionRule,
    requiresReboot: options.requiresReboot || false,
    adminUserId: options.adminUserId,
  });

  return {
    packageId: pkgRow.id,
    packageVersionId,
    packageName: finalName,
    packageFormat: format,
    version: finalVersion,
    fileSizeBytes: upload.fileSizeBytes,
    sha256: upload.sha256,
    storagePath: upload.storagePath,
    installArgs: finalInstallArgs,
    uninstallArgs: options.uninstallArgs || (format === "msi" ? "/qn /norestart" : undefined),
    detectionRule: finalDetectionRule,
    requiresReboot: options.requiresReboot || false,
  };
}

async function writePackageVersion(record: {
  packageId: string;
  organizationId: string;
  version: string;
  format: "msi" | "exe" | "msix" | "zip";
  storagePath: string;
  sha256: string;
  fileSizeBytes: number;
  installArgs: string;
  uninstallArgs?: string;
  detectionRule: DetectionRule;
  requiresReboot: boolean;
  adminUserId?: string;
}): Promise<string> {
  const supabase = createServiceClient();
  const { data: versionRow, error: verErr } = await supabase
    .from("software_package_versions")
    .upsert(
      {
        package_id: record.packageId,
        organization_id: record.organizationId,
        version: record.version,
        package_format: record.format,
        storage_path: record.storagePath,
        sha256: record.sha256,
        file_size_bytes: record.fileSizeBytes,
        install_args: record.installArgs,
        uninstall_args:
          record.uninstallArgs || (record.format === "msi" ? "/qn /norestart" : undefined),
        detection_rules: record.detectionRule,
        requires_reboot: record.requiresReboot,
        approval_status: "approved",
        approved_at: new Date().toISOString(),
        approved_by: record.adminUserId || null,
        published_at: new Date().toISOString(),
        created_by: record.adminUserId || null,
      },
      { onConflict: "package_id,version" }
    )
    .select("id")
    .single();

  if (verErr || !versionRow) {
    throw new Error(`Failed to create package version record: ${verErr?.message || "Unknown error"}`);
  }

  return versionRow.id;
}

export async function createDeployments(
  pkg: {
    packageId: string;
    packageVersionId?: string;
    packageName: string;
    packageFormat: "msi" | "exe" | "msix" | "zip";
    version: string;
    fileSizeBytes: number;
    sha256: string;
    storagePath: string;
    installArgs: string;
    uninstallArgs?: string;
    repairArgs?: string;
    detectionRule: DetectionRule;
    requiresReboot: boolean;
    timeoutSeconds?: number;
  },
  targets: Array<{ deviceId: string; hostname?: string; isOnline?: boolean }>,
  organizationId: string,
  requestedBy?: string
): Promise<DeploymentJobRecord[]> {
  const supabase = createServiceClient();
  const versionId = pkg.packageVersionId || pkg.packageId;

  const jobsToInsert = targets.map((target) => ({
    organization_id: organizationId,
    device_id: target.deviceId,
    package_version_id: versionId,
    operation: "install" as const,
    // Always 'queued': the deployment_state enum has no 'waiting_for_device'
    // value, so inserting that state failed the whole request. A queued job is
    // claimed by the agent on its next poll, which means an offline endpoint
    // installs as soon as it reconnects (typically within seconds) and an
    // online endpoint is picked up immediately.
    state: "queued" as const,
    progress: 0,
    attempts: 0,
    max_attempts: 2,
    requested_by: requestedBy || null,
    scheduled_for: new Date().toISOString(),
  }));

  const { data: insertedJobs, error } = await supabase
    .from("deployment_jobs")
    .insert(jobsToInsert)
    .select("*");

  if (error) {
    throw new Error(`Failed to insert deployment jobs: ${error.message}`);
  }

  const targetMap = new Map(targets.map((t) => [t.deviceId, t.hostname]));

  return (insertedJobs || []).map((job) => ({
    id: job.id,
    package_id: pkg.packageId,
    package_version_id: job.package_version_id,
    package_name: pkg.packageName,
    package_format: pkg.packageFormat,
    version: pkg.version,
    file_name: path.basename(pkg.storagePath),
    file_size_bytes: pkg.fileSizeBytes,
    sha256: pkg.sha256,
    storage_path: pkg.storagePath,
    device_id: job.device_id,
    device_hostname: targetMap.get(job.device_id) || "Windows Host",
    organization_id: job.organization_id,
    operation: job.operation || "install",
    install_args: pkg.installArgs,
    uninstall_args: pkg.uninstallArgs,
    repair_args: pkg.repairArgs,
    detection_rules: pkg.detectionRule,
    requires_reboot: pkg.requiresReboot,
    timeout_seconds: pkg.timeoutSeconds || 600,
    state: job.state,
    progress: job.progress || 0,
    attempts: job.attempts || 0,
    max_attempts: job.max_attempts || 2,
    exit_code: job.exit_code,
    output: job.stdout_text,
    error_summary: job.error_summary,
    reboot_required: job.reboot_required,
    requested_by: job.requested_by,
    created_at: job.created_at,
    started_at: job.started_at,
    completed_at: job.completed_at,
    updated_at: job.updated_at,
  }));
}

export async function getPendingDeploymentsCount(deviceId: string): Promise<number> {
  const supabase = createServiceClient();
  const { count, error } = await supabase
    .from("deployment_jobs")
    .select("id", { count: "exact", head: true })
    .eq("device_id", deviceId)
    .in("state", ["queued", "waiting_for_device", "downloading", "installing", "validating", "verifying"]);

  if (error) return 0;
  return count || 0;
}

export async function claimNextDeployment(
  deviceId: string
): Promise<(DeploymentJobRecord & { download_url: string | null }) | null> {
  const supabase = createServiceClient();
  const { data, error } = await supabase.rpc("rmm_claim_deployment", {
    p_device_id: deviceId,
  });

  if (error || !data) return null;
  const job = (Array.isArray(data) ? data[0] : data) as DeploymentJobRecord;
  if (!job) return null;

  const { data: signed } = await supabase.storage
    .from(PACKAGE_BUCKET)
    .createSignedUrl(job.storage_path, 900);

  return {
    ...job,
    // The agent must always download via a short-lived signed Storage URL. The
    // authenticated dashboard download route is not an agent transport and was
    // previously an unauthenticated fallback.
    download_url: signed?.signedUrl ?? null,
  };
}

export async function updateDeploymentProgress(
  jobId: string,
  update: {
    state?: DeploymentState;
    progress?: number | null;
    exit_code?: number | null;
    output?: string | null;
    error?: string | null;
    reboot_required?: boolean | null;
  }
): Promise<DeploymentJobRecord | null> {
  const supabase = createServiceClient();
  const updatePayload: Record<string, unknown> = {
    updated_at: new Date().toISOString(),
  };

  if (update.state) updatePayload.state = update.state;
  if (typeof update.progress === "number") updatePayload.progress = update.progress;
  if (update.exit_code !== undefined) updatePayload.exit_code = update.exit_code;
  if (update.output !== undefined) updatePayload.stdout_text = update.output;
  if (update.error !== undefined) updatePayload.error_summary = update.error;
  if (typeof update.reboot_required === "boolean") updatePayload.reboot_required = update.reboot_required;

  if (
    update.state === "succeeded" ||
    update.state === "failed" ||
    update.state === "cancelled" ||
    update.state === "reboot_required"
  ) {
    updatePayload.completed_at = new Date().toISOString();
  }

  const { data, error } = await supabase
    .from("deployment_jobs")
    .update(updatePayload)
    .eq("id", jobId)
    .select("*")
    .maybeSingle();

  if (error || !data) return null;
  return getDeploymentById(jobId);
}

export async function cancelDeployment(jobId: string, organizationId?: string): Promise<boolean> {
  const supabase = createServiceClient();
  let query = supabase
    .from("deployment_jobs")
    .update({
      state: "cancelled",
      completed_at: new Date().toISOString(),
      error_summary: "Cancelled by administrator",
    })
    .eq("id", jobId)
    .not("state", "in", '("succeeded","failed","cancelled")');

  if (organizationId) {
    query = query.eq("organization_id", organizationId);
  }

  const { error } = await query;
  return !error;
}

export async function retryDeployment(jobId: string, organizationId?: string): Promise<boolean> {
  const supabase = createServiceClient();
  let query = supabase
    .from("deployment_jobs")
    .update({
      state: "queued",
      progress: 0,
      exit_code: null,
      stdout_text: null,
      error_summary: null,
      reboot_required: false,
      started_at: null,
      completed_at: null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", jobId);

  if (organizationId) {
    query = query.eq("organization_id", organizationId);
  }

  const { error } = await query;
  return !error;
}

export async function getPackageFilePath(): Promise<string | null> {
  // Backwards compatibility helper
  return null;
}

export async function getAllDeployments(organizationId?: string): Promise<DeploymentJobRecord[]> {
  const supabase = createServiceClient();
  let query = supabase
    .from("deployment_jobs")
    .select(`
      *,
      devices:device_id (hostname, display_name),
      software_package_versions:package_version_id (
        id, package_id, version, package_format, storage_path, sha256, file_size_bytes,
        install_args, uninstall_args, repair_args, detection_rules, requires_reboot,
        software_packages:package_id (name)
      )
    `)
    .order("created_at", { ascending: false })
    .limit(100);

  if (organizationId) {
    query = query.eq("organization_id", organizationId);
  }

  const { data, error } = await query;
  if (error || !data) return [];

  return data.map((row) => {
    const version = row.software_package_versions;
    const pkg = version?.software_packages;
    const device = row.devices;
    return {
      id: row.id,
      package_id: version?.package_id || "",
      package_version_id: row.package_version_id,
      package_name: pkg?.name || "Software Package",
      package_format: version?.package_format || "exe",
      version: version?.version || "1.0.0",
      file_name: path.basename(version?.storage_path || "package"),
      file_size_bytes: version?.file_size_bytes || 0,
      sha256: version?.sha256 || "",
      storage_path: version?.storage_path || "",
      device_id: row.device_id,
      device_hostname: device?.hostname || device?.display_name || "Windows Host",
      organization_id: row.organization_id,
      operation: row.operation || "install",
      install_args: version?.install_args,
      uninstall_args: version?.uninstall_args,
      repair_args: version?.repair_args,
      detection_rules: version?.detection_rules || {},
      requires_reboot: version?.requires_reboot || false,
      timeout_seconds: 600,
      state: row.state,
      progress: row.progress || 0,
      attempts: row.attempts || 0,
      max_attempts: row.max_attempts || 2,
      exit_code: row.exit_code,
      output: row.stdout_text,
      error_summary: row.error_summary,
      reboot_required: row.reboot_required,
      requested_by: row.requested_by,
      created_at: row.created_at,
      started_at: row.started_at,
      completed_at: row.completed_at,
      updated_at: row.updated_at,
    };
  });
}

export async function getDeploymentById(id: string, organizationId?: string): Promise<DeploymentJobRecord | null> {
  const supabase = createServiceClient();
  let query = supabase
    .from("deployment_jobs")
    .select(`
      *,
      devices:device_id (hostname, display_name),
      software_package_versions:package_version_id (
        id, package_id, version, package_format, storage_path, sha256, file_size_bytes,
        install_args, uninstall_args, repair_args, detection_rules, requires_reboot,
        software_packages:package_id (name)
      )
    `)
    .eq("id", id);

  if (organizationId) {
    query = query.eq("organization_id", organizationId);
  }

  const { data, error } = await query.maybeSingle();
  if (error || !data) return null;

  const version = data.software_package_versions;
  const pkg = version?.software_packages;
  const device = data.devices;

  return {
    id: data.id,
    package_id: version?.package_id || "",
    package_version_id: data.package_version_id,
    package_name: pkg?.name || "Software Package",
    package_format: version?.package_format || "exe",
    version: version?.version || "1.0.0",
    file_name: path.basename(version?.storage_path || "package"),
    file_size_bytes: version?.file_size_bytes || 0,
    sha256: version?.sha256 || "",
    storage_path: version?.storage_path || "",
    device_id: data.device_id,
    device_hostname: device?.hostname || device?.display_name || "Windows Host",
    organization_id: data.organization_id,
    operation: data.operation || "install",
    install_args: version?.install_args,
    uninstall_args: version?.uninstall_args,
    repair_args: version?.repair_args,
    detection_rules: version?.detection_rules || {},
    requires_reboot: version?.requires_reboot || false,
    timeout_seconds: 600,
    state: data.state,
    progress: data.progress || 0,
    attempts: data.attempts || 0,
    max_attempts: data.max_attempts || 2,
    exit_code: data.exit_code,
    output: data.stdout_text,
    error_summary: data.error_summary,
    reboot_required: data.reboot_required,
    requested_by: data.requested_by,
    created_at: data.created_at,
    started_at: data.started_at,
    completed_at: data.completed_at,
    updated_at: data.updated_at,
  };
}
