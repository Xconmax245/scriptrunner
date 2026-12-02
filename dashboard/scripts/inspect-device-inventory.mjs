import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";

const env = Object.fromEntries(
  readFileSync(new URL("../.env.local", import.meta.url), "utf8")
    .split(/\r?\n/)
    .filter((line) => line && !line.trim().startsWith("#") && line.includes("="))
    .map((line) => {
      const idx = line.indexOf("=");
      return [line.slice(0, idx).trim(), line.slice(idx + 1).trim().replace(/^["']|["']$/g, "")];
    })
);

const supabase = createClient(
  env.NEXT_PUBLIC_SUPABASE_URL,
  env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false } }
);

const deviceId = "c7e8c3a2-322a-4ed9-b507-2b967d1ff6f5";

const { data: device, error: deviceError } = await supabase
  .from("devices")
  .select("*")
  .eq("id", deviceId)
  .single();

if (deviceError) {
  console.error("device error:", deviceError.message);
  process.exit(1);
}

const { id, api_key_hash, ...safeDevice } = device;
console.log("DEVICE COLUMNS:", JSON.stringify(safeDevice, null, 2));

const { data: inventory, error: inventoryError } = await supabase
  .from("device_inventory")
  .select("hardware, os, network, data_quality, collected_at")
  .eq("device_id", deviceId)
  .maybeSingle();

if (inventoryError) console.error("inventory error:", inventoryError.message);
console.log("INVENTORY:", JSON.stringify(inventory, null, 2));
