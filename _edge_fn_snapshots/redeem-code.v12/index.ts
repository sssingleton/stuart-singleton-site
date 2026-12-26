import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { giveBack, ipKey, takeTry } from "./_limit.ts";

// redeem-code v12 (2026-12-26): names the link from codes to packs. Since code_packs was added there are two, so
// every redeem failed with "Failed to look up code" (v10 too). Rollback: v11, which has that fault.
// redeem-code v11 (2026-12-26): the count goes up in one database step (claim_code_use), so requests sent
// together can't pass max_redemptions. 20 wrong codes per visitor every 15 minutes, then 429.
// Rollback: redeploy redeem-code.v10.ts with verify_jwt:false.

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const { code } = await req.json();

    if (!code || typeof code !== "string") {
      return new Response(
        JSON.stringify({ error: "Missing or invalid code" }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY") || Deno.env.get("SUPABASE_PUBLISHABLE_KEY")!;

    const authHeader = req.headers.get("Authorization");
    let userId: string | null = null;

    if (authHeader) {
      const token = authHeader.replace("Bearer ", "");
      const userClient = createClient(supabaseUrl, anonKey, {
        global: { headers: { Authorization: authHeader } },
      });
      const { data: { user } } = await userClient.auth.getUser(token);
      userId = user?.id ?? null;
    }

    const adminClient = createClient(supabaseUrl, serviceRoleKey);

    const key = await ipKey(req, "redeem-code");
    if (!(await takeTry(adminClient, key, 20, 900))) {
      return new Response(
        JSON.stringify({ error: "Too many tries. Wait 15 minutes and try again." }),
        { status: 429, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const normalizedCode = code.trim().toUpperCase();

    const { data: codeRecord, error: codeError } = await adminClient
      .from("codes")
      .select("*, packs!codes_pack_id_fkey(*)")
      .eq("code", normalizedCode)
      .maybeSingle();

    if (codeError) {
      console.error("Code lookup error:", codeError);
      return new Response(
        JSON.stringify({ error: "Failed to look up code" }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    if (!codeRecord) {
      return new Response(
        JSON.stringify({ error: "Invalid code" }),
        { status: 404, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    await giveBack(adminClient, key);

    if (codeRecord.expires_at && new Date(codeRecord.expires_at) < new Date()) {
      return new Response(
        JSON.stringify({ error: "Code has expired" }),
        { status: 410, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const { data: claimed, error: claimError } = await adminClient.rpc("claim_code_use", { p_code_id: codeRecord.id });
    if (claimError) {
      console.error("claim_code_use:", claimError);
      return new Response(
        JSON.stringify({ error: "Could not redeem the code. Try again." }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }
    if (!claimed) {
      return new Response(
        JSON.stringify({ error: "Code has reached maximum redemptions" }),
        { status: 410, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    if (userId) {
      const { error: redemptionError } = await adminClient
        .from("redemptions")
        .upsert(
          { code_id: codeRecord.id, user_id: userId },
          { onConflict: "code_id,user_id" }
        );
      if (redemptionError) {
        console.error("Redemption record error:", redemptionError);
      }
    }

    let unlockedPacks: string[] = [];

    if (codeRecord.is_bundle) {
      const { data: allPacks } = await adminClient
        .from("packs")
        .select("slug")
        .eq("is_active", true);
      unlockedPacks = (allPacks || []).map((p: { slug: string }) => p.slug);
    } else if (codeRecord.packs) {
      unlockedPacks = [codeRecord.packs.slug];
    }

    console.log("Code redeemed. Unlocked packs:", unlockedPacks);

    return new Response(
      JSON.stringify({
        success: true,
        unlockedPacks,
        packName: codeRecord.is_bundle
          ? "All Packs Bundle"
          : codeRecord.packs?.name || "Unknown Pack",
      }),
      { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (err) {
    console.error("Unexpected error:", err);
    return new Response(
      JSON.stringify({ error: "Internal server error" }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});
