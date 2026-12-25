#!/usr/bin/env node
/**
 * Create (or refresh) the read-only demo account behind the /demo link.
 *
 * Run from backend/ with backend/.env filled in:
 *   npm run seed:demo -- --images ../demo-images   # scan photos with Claude Vision
 *   npm run seed:demo -- --copy-from you@x.com     # copy an existing account's wardrobe
 *   npm run seed:demo                              # keep wardrobe, regenerate wear history
 *
 * --images and --copy-from replace the demo wardrobe. The wear history is
 * always regenerated (a few outfits, all over a week old).
 */

const path = require('path');
const fs = require('fs');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const { getAdminClient } = require('../src/config/supabase');
const { getDemoCredentials } = require('../src/config/demo');
const { detectClothingItem } = require('../src/services/vision');
const { uploadScanImage } = require('../src/services/storage');
const { toDbItem } = require('../src/utils/wardrobeMapper');
const { regenerateDemoHistory } = require('../src/services/demoHistory');

const db = () => getAdminClient();
const MIME_BY_EXT = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--images') args.images = argv[++i];
    else if (argv[i] === '--copy-from') args.copyFrom = argv[++i];
    else throw new Error(`Unknown argument: ${argv[i]}`);
  }
  if (args.images && args.copyFrom) throw new Error('Use either --images or --copy-from, not both');
  return args;
}

async function findUserByEmail(email) {
  const target = email.trim().toLowerCase();
  for (let page = 1; ; page += 1) {
    const { data, error } = await db().auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw new Error(`listUsers failed: ${error.message}`);
    const hit = data.users.find((u) => (u.email || '').toLowerCase() === target);
    if (hit) return hit;
    if (data.users.length < 1000) return null;
  }
}

async function ensureDemoUser({ email, password }) {
  const existing = await findUserByEmail(email);
  if (existing) {
    const { error } = await db().auth.admin.updateUserById(existing.id, { password, email_confirm: true });
    if (error) throw new Error(`Updating demo user failed: ${error.message}`);
    return existing.id;
  }
  const { data, error } = await db().auth.admin.createUser({ email, password, email_confirm: true });
  if (error) throw new Error(`Creating demo user failed: ${error.message}`);
  return data.user.id;
}

async function scanImages(userId, dir) {
  const files = fs.readdirSync(dir)
    .filter((f) => MIME_BY_EXT[path.extname(f).toLowerCase()])
    .sort();
  if (files.length === 0) throw new Error(`No .jpg, .png or .webp files in ${dir}`);

  const rows = [];
  for (const [i, file] of files.entries()) {
    const mime = MIME_BY_EXT[path.extname(file).toLowerCase()];
    const buffer = fs.readFileSync(path.join(dir, file));
    process.stdout.write(`  [${i + 1}/${files.length}] ${file} … `);
    const detected = await detectClothingItem(buffer, mime, null);
    const itemId = `itm_demo${String(i + 1).padStart(3, '0')}`;
    const imageUrl = await uploadScanImage(userId, itemId, buffer, mime);
    rows.push(toDbItem(userId, itemId, { ...detected, image_url: imageUrl }));
    console.log(`${detected.name} (${detected.category}${detected.layer ? `/${detected.layer}` : ''})`);
  }
  return rows;
}

async function copyWardrobe(userId, sourceEmail) {
  const source = await findUserByEmail(sourceEmail);
  if (!source) throw new Error(`No account with email ${sourceEmail}`);
  const { data, error } = await db().from('wardrobe_items').select('*').eq('user_id', source.id);
  if (error) throw new Error(error.message);
  if (!data || data.length === 0) throw new Error(`${sourceEmail} has no wardrobe items`);
  return data.map((row, i) => toDbItem(userId, `itm_demo${String(i + 1).padStart(3, '0')}`, row));
}

async function replaceWardrobe(userId, rows) {
  const { error: delErr } = await db().from('wardrobe_items').delete().eq('user_id', userId);
  if (delErr) throw new Error(delErr.message);
  const { error: insErr } = await db().from('wardrobe_items').insert(rows);
  if (insErr) throw new Error(insErr.message);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const creds = getDemoCredentials();
  if (!creds) throw new Error('Set DEMO_EMAIL and DEMO_PASSWORD in backend/.env');

  console.log(`Demo account: ${creds.email}`);
  const userId = await ensureDemoUser(creds);

  const { error: profErr } = await db().from('profiles').upsert({
    id: userId,
    email: creds.email,
    name: 'Demo User',
    preferences: { age: '', gender: '', height: '', weight: '', skinTone: 'Medium', stylePreference: ['casual', 'smart_casual'] },
  });
  if (profErr) throw new Error(profErr.message);

  let rows = null;
  if (args.images) {
    console.log(`Scanning photos in ${args.images}:`);
    rows = await scanImages(userId, path.resolve(args.images));
  } else if (args.copyFrom) {
    console.log(`Copying wardrobe from ${args.copyFrom}`);
    rows = await copyWardrobe(userId, args.copyFrom);
  }
  if (rows) {
    await replaceWardrobe(userId, rows);
    console.log(`Wardrobe replaced: ${rows.length} items`);
  }

  const result = await regenerateDemoHistory(userId);
  console.log(`Wear history regenerated: ${result.logs} days logged across ${result.items} items`);
  if (result.items === 0) console.log('The demo wardrobe is empty: run again with --images or --copy-from.');
}

main().catch((err) => {
  console.error(`seed-demo failed: ${err.message}`);
  process.exit(1);
});
