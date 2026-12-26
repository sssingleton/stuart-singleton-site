import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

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

    const normalizedCode = code.trim().toUpperCase();
    console.log(`Attempting to redeem code: ${normalizedCode}`);

    const { data: codeRecord, error: codeError } = await adminClient
      .from("codes")
      .select("*, packs(*)")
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
      console.log("Code not found:", normalizedCode);
      return new Response(
        JSON.stringify({ error: "Invalid code" }),
        { status: 404, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    if (codeRecord.expires_at && new Date(codeRecord.expires_at) < new Date()) {
      return new Response(
        JSON.stringify({ error: "Code has expired" }),
        { status: 410, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    if (
      codeRecord.max_redemptions &&
      codeRecord.redeemed_count >= codeRecord.max_redemptions
    ) {
      return new Response(
        JSON.stringify({ error: "Code has reached maximum redemptions" }),
        { status: 410, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const { error: updateError } = await adminClient
      .from("codes")
      .update({ redeemed_count: (codeRecord.redeemed_count || 0) + 1 })
      .eq("id", codeRecord.id);

    if (updateError) {
      console.error("Failed to update redeemed_count:", updateError);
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

    console.log(`Code ${normalizedCode} redeemed successfully. Unlocked packs:`, unlockedPacks);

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
