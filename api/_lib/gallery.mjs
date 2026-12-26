// What the gallery and shop draw from: public photos, their order, print-master sizes and
// active print sets. Used by /api/gallery (minutes old) and generate-gallery.js (the copy
// saved in the repo). Public photos only, and tags that name people are left out.
const SELECTS = {
  // Same order as loadPhotos() in index.html.
  photos: 'photos?select=id,src,tags,span,camera,for_sale,mockup_url,mockup_frame_black,mockup_frame_white,mockup_frame_natural,img_w,img_h,title,phash' +
    '&hidden=eq.false&order=sort_order.asc,created_at.desc,id.asc',
  order: 'rpc/gallery_photo_order?order=pos.asc,photo_id.asc',
  masters: 'photo_assets?select=photo_id,width,height&variant=eq.print-master&order=id.asc',
  sets: 'print_sets?select=name,slug,photo_ids,family,sort,created_at,active,cover_photo_id' +
    '&active=eq.true&order=sort.asc,created_at.desc,slug.asc',
};

// The people list lives in index.html (TAG_GROUPS); read it there so there is one copy.
export function peopleTags(indexHtml) {
  const m = String(indexHtml || '').match(/key: 'people',[^\n]*?tags: \[([^\]]*)\]/);
  const names = m ? [...m[1].matchAll(/'((?:[^'\\]|\\.)*)'/g)].map(x => x[1].replace(/\\(.)/g, '$1').toLowerCase()) : [];
  if (!names.length) throw new Error('people tag list not found in index.html: refusing to publish tags unfiltered');
  return new Set(names);
}

// getJson(path, label) reads one page from the Supabase REST API.
export async function buildGallery(getJson, indexHtml) {
  const people = peopleTags(indexHtml);
  const readAll = async (key) => {
    const out = [];
    for (;;) {
      const page = await getJson(`${SELECTS[key]}&limit=1000&offset=${out.length}`, key);
      if (!Array.isArray(page)) throw new Error(`${key}: unexpected answer`);
      out.push(...page);
      if (page.length < 1000) return out;
    }
  };
  const [rows, rank, masters, sets] = await Promise.all(['photos', 'order', 'masters', 'sets'].map(readAll));
  if (!rows.length) throw new Error('no photos came back');

  const master = {};
  for (const a of masters) if (a.width && a.height) master[a.photo_id] = a;

  const photos = rows.map(p => {
    const tags = (p.tags || '').split(',').map(t => t.trim()).filter(t => t && !people.has(t.toLowerCase())).join(', ');
    const o = { ...p, tags, hidden: false };
    if (master[p.id]) { o.masterW = master[p.id].width; o.masterH = master[p.id].height; }
    for (const k of Object.keys(o)) if (o[k] === null || o[k] === '') delete o[k];
    return o;
  });
  return { photos, order: rank.map(r => r.photo_id), sets };
}
