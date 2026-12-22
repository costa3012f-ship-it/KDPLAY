import { createClient } from "npm:@supabase/supabase-js@2";

const PAGE_SIZE = 100;
const MAX_PAGES = 1000;
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "content-type": "application/json; charset=utf-8" },
  });

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { status: 200, headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return json({ ok: false, error: "Method not allowed" }, 405);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return json({ ok: false, error: "Invalid JSON request body." }, 400);
  }
  if (!body || typeof body !== "object") {
    return json({ ok: false, error: "Invalid request body." }, 400);
  }

  const action = (body as Record<string, unknown>).action;
  if (action === "record-view") {
    const recordBody = body as Record<string, unknown>;
    const movieId = typeof recordBody.movieId === "string" ? recordBody.movieId.trim() : "";
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!supabaseUrl || !serviceRoleKey) {
      console.error("Missing Supabase URL or service role key for movie view tracking.");
      return json({ ok: false, error: "Movie view tracking is not configured on the server." }, 500);
    }
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(movieId)) {
      return json({ ok: false, error: "Invalid movie ID." }, 400);
    }

    const trackingClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: movie, error: movieError } = await trackingClient
      .from("catalogo")
      .select("titulo")
      .eq("id", movieId)
      .maybeSingle();
    if (movieError) {
      console.error("Could not validate movie view:", movieError.message);
      return json({ ok: false, error: "Could not validate this movie." }, 500);
    }
    if (!movie) {
      return json({ ok: false, error: "Movie not found in the catalog." }, 404);
    }

    const title = typeof movie.titulo === "string" && movie.titulo.trim()
      ? movie.titulo.trim()
      : "Película";
    const { error: insertError } = await trackingClient.from("movie_view_events").insert({
      movie_id: movieId,
      movie_title: title,
    });
    if (insertError) {
      console.error("Could not record movie view:", insertError.message);
      return json({ ok: false, error: "Could not record this movie view." }, 500);
    }

    const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const { error: cleanupError } = await trackingClient
      .from("movie_view_events")
      .delete()
      .lt("viewed_at", cutoff);
    if (cleanupError) {
      console.error("Could not clean up expired movie views:", cleanupError.message);
      return json({ ok: false, error: "Could not clean up expired movie views." }, 500);
    }
    return json({ ok: true });
  }

  const adminEmail = Deno.env.get("SYNC_ADMIN_EMAIL")?.trim().toLowerCase();
  const anonKey = req.headers.get("apikey") || Deno.env.get("SUPABASE_ANON_KEY");
  const authorization = req.headers.get("authorization") || "";
  const accessToken = authorization.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!supabaseUrl || !adminEmail || !anonKey) {
    console.error("Missing Supabase URL, public API key, or SYNC_ADMIN_EMAIL.");
    return json({ ok: false, error: "Server authentication is not configured." }, 500);
  }
  if (!accessToken) {
    return json({ ok: false, error: "Sign in with the administrator account." }, 401);
  }

  const authClient = createClient(supabaseUrl, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: authData, error: authError } = await authClient.auth.getUser(accessToken);
  if (authError || !authData.user) {
    return json({ ok: false, error: "The sign-in session is invalid or expired." }, 401);
  }

  const user = authData.user;
  if (!user.email_confirmed_at || user.email?.trim().toLowerCase() !== adminEmail) {
    return json({ ok: false, error: "This account is not authorized to administer KD Play." }, 403);
  }

  if (action === "authorize") {
    return json({ ok: true, authorized: true });
  }
  if (action !== "sync" && action !== "views-24h") {
    return json({ ok: false, error: "Unsupported action." }, 400);
  }

  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!serviceRoleKey) {
    console.error("Missing Supabase service role key.");
    return json({ ok: false, error: "Server data access is not configured." }, 500);
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  if (action === "views-24h") {
    const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const { error: cleanupError } = await supabase
      .from("movie_view_events")
      .delete()
      .lt("viewed_at", cutoff);
    if (cleanupError) {
      console.error("Could not clean up expired movie views:", cleanupError.message);
      return json({ ok: false, error: "Could not clean up expired movie views." }, 500);
    }

    const { data: statsRows, error: statsError } = await supabase.rpc("movie_view_stats_24h");
    if (statsError) {
      console.error("Could not load 24-hour movie view stats:", statsError.message);
      return json({ ok: false, error: "Could not load 24-hour movie view stats." }, 500);
    }
    if (!Array.isArray(statsRows)) {
      console.error("Movie view stats function returned an invalid response.");
      return json({ ok: false, error: "Movie view stats are unavailable." }, 500);
    }

    const movies: Array<{ movieId: string; title: string; views: number }> = [];
    for (const row of statsRows) {
      if (!row || typeof row !== "object") continue;
      const stat = row as Record<string, unknown>;
      const movieId = typeof stat.movie_id === "string" ? stat.movie_id : "";
      const title = typeof stat.movie_title === "string" ? stat.movie_title : "Película";
      const views = Number(stat.views);
      if (!movieId || !Number.isFinite(views) || views < 0) continue;
      movies.push({ movieId, title, views });
    }
    const totalViews = movies.reduce((total, movie) => total + movie.views, 0);
    return json({ ok: true, totalViews, movies });
  }

  const libraryId = Deno.env.get("BUNNY_LIBRARY_ID")?.trim();
  const bunnyApiKey = Deno.env.get("BUNNY_API_KEY")?.trim();
  const cdnHostname = Deno.env.get("BUNNY_CDN_HOSTNAME")?.trim();
  if (!libraryId || !bunnyApiKey || !cdnHostname) {
    console.error("Missing Bunny sync secrets.");
    return json({ ok: false, error: "Bunny sync is not configured on the server." }, 500);
  }

  const videos: Array<{ guid: string; title: string; thumbnailFileName: string }> = [];

  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const url = new URL(
      `https://video.bunnycdn.com/library/${encodeURIComponent(libraryId)}/videos`,
    );
    url.searchParams.set("page", String(page));
    url.searchParams.set("itemsPerPage", String(PAGE_SIZE));

    const bunnyResponse = await fetch(url, {
      headers: { AccessKey: bunnyApiKey, Accept: "application/json" },
    });
    if (!bunnyResponse.ok) {
      console.error(`Bunny video listing failed with HTTP ${bunnyResponse.status}.`);
      return json(
        { ok: false, error: `Bunny rejected the request (HTTP ${bunnyResponse.status}).` },
        502,
      );
    }

    const bunnyData: unknown = await bunnyResponse.json();
    if (!bunnyData || typeof bunnyData !== "object") {
      console.error("Bunny returned an invalid video listing.");
      return json({ ok: false, error: "Bunny returned an invalid video listing." }, 502);
    }

    const listing = bunnyData as { items?: unknown; totalItems?: unknown };
    if (!Array.isArray(listing.items)) {
      console.error("Bunny video listing did not include an items array.");
      return json({ ok: false, error: "Bunny returned an invalid video listing." }, 502);
    }

    for (const item of listing.items) {
      if (!item || typeof item !== "object") continue;
      const video = item as {
        guid?: unknown;
        title?: unknown;
        thumbnailFileName?: unknown;
      };
      const guid = typeof video.guid === "string" ? video.guid.trim() : "";
      if (!guid) continue;
      videos.push({
        guid,
        title: typeof video.title === "string" && video.title.trim()
          ? video.title.trim()
          : "Sin título",
        thumbnailFileName: typeof video.thumbnailFileName === "string" &&
            video.thumbnailFileName.trim()
          ? video.thumbnailFileName.trim()
          : "thumbnail.jpg",
      });
    }

    const totalItems = Number(listing.totalItems);
    if (
      listing.items.length < PAGE_SIZE ||
      (Number.isFinite(totalItems) && totalItems > 0 && page * PAGE_SIZE >= totalItems)
    ) {
      break;
    }
    if (page === MAX_PAGES) {
      console.error(`Bunny listing exceeded the ${MAX_PAGES}-page safety limit.`);
      return json({ ok: false, error: "Bunny returned too many pages to sync safely." }, 502);
    }
  }

  const rows = videos.map((video) => {
    const videoUrl = `https://iframe.mediadelivery.net/embed/${libraryId}/${video.guid}`;
    return {
      id: video.guid,
      titulo: video.title,
      tipo: "pelicula",
      genero: "General",
      calidad: "HD",
      pin: "PIN",
      portada_url: `https://${cdnHostname}/${video.guid}/${encodeURIComponent(video.thumbnailFileName)}`,
      video_url: videoUrl,
      destacado: false,
      activo: true,
    };
  });

  if (rows.length === 0) {
    return json({ ok: true, synced: 0 });
  }

  const videoUrls = rows.map((row) => row.video_url);
  const { data: existingRows, error: lookupError } = await supabase
    .from("catalogo")
    .select("id, video_url")
    .in("video_url", videoUrls);
  if (lookupError) {
    console.error("Supabase catalog lookup failed:", lookupError.message);
    return json({ ok: false, error: "Could not read the existing movie catalog." }, 500);
  }

  const existingIds = new Map(
    (existingRows || []).map((row) => [row.video_url, row.id]),
  );
  const upsertRows = rows.map((row) => {
    const existingId = existingIds.get(row.video_url);
    return { ...row, id: existingId || row.id };
  });
  const { error: upsertError } = await supabase
    .from("catalogo")
    .upsert(upsertRows, { onConflict: "id" });
  if (upsertError) {
    console.error("Supabase catalog upsert failed:", upsertError.message);
    return json({ ok: false, error: "Could not update the movie catalog." }, 500);
  }

  return json({ ok: true, synced: upsertRows.length });
});
