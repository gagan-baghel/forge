// Run with Node 24 after installing the project's existing dependencies.
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { marketplaceCatalog } from '../src/lib/seed.ts';
const origin = 'https://docs-eta-sooty.vercel.app';
const repo = 'https://github.com/gagan-baghel/forge';
const escape = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
assert.equal(escape('<a "x">&'), '&lt;a &quot;x&quot;&gt;&amp;');
const packs = marketplaceCatalog().map(x => x.gap).filter(x => !['market-research-desk', 'finance-desk'].includes(x.slug));
assert.equal(new Set(packs.map(p => p.slug)).size, packs.length);
const page = (title, description, path, body) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(title)} | Forge</title><meta name="description" content="${escape(description)}">
<link rel="canonical" href="${origin}${path}"><meta property="og:url" content="${origin}${path}"><meta property="og:type" content="website"><meta property="og:title" content="${escape(title)} | Forge"><meta property="og:description" content="${escape(description)}">
<link rel="stylesheet" href="/site.css"><link rel="stylesheet" href="/packs.css"></head>
<body><header><div class="wrap"><a class="brand" href="/">Forge</a><nav aria-label="Main"><a href="/packs/">Agent packs</a><a href="${repo}">Source</a><a href="${repo}/releases/latest">Download</a></nav></div></header>
<main class="wrap pack-page"><p class="label">AI agent packs for macOS</p><h1>${escape(title)}</h1><p class="sub">${escape(description)}</p>${body}</main>
<footer><div class="wrap"><a href="/">Forge</a><a href="${repo}/issues">Help and feedback</a></div></footer></body></html>\n`;
const paths = ['/','/packs/'];
await mkdir(new URL('../docs/packs/', import.meta.url), {recursive:true});
for (const pack of packs) {
  assert.match(pack.slug, /^[a-z0-9-]+$/);
  const path = `/packs/${pack.slug}/`;
  paths.push(path);
  const body = `<h2>Meet the team</h2><div class="pack-grid">${pack.agents.map(a => `<article><h3>${escape(a.name)}</h3><p>${escape(a.role)}</p><ul>${a.skills.filter(s=>s.enabled).map(s=>`<li>${escape(s.name)}: ${escape(s.description)}</li>`).join('')}</ul></article>`).join('')}</div>
${pack.knowledge?.length ? `<h2>Shared knowledge included</h2><ul>${pack.knowledge.map(d=>`<li>${escape(d.title)}</li>`).join('')}</ul>` : '<p>Add your own reference documents to give this team context for your work.</p>'}
<h2>Start with ${escape(pack.name)}</h2><ol><li><a href="${repo}/releases/latest">Download Forge for macOS</a> and connect your Claude runtime.</li><li>Open Marketplace, find <strong>${escape(pack.name)}</strong>, and install the pack.</li><li>Open the pack chat and describe your task. Forge selects an agent and can hand work between up to three agents.</li></ol>
<p>You can also open an agent directly for a single-agent response. Customize its instructions, skills, knowledge and memory before running it. Remote chat uses Telegram or Discord while Forge is running on your Mac.</p>
<p>Workspace data is stored locally. Prompts and relevant context go to your configured model provider; connected tools use their own services. Review generated work before using it.</p><p><a href="/packs/">Explore all packs</a></p>`;
  await mkdir(new URL(`../docs${path}`, import.meta.url), {recursive:true});
  await writeFile(new URL(`../docs${path}index.html`, import.meta.url), page(pack.name,pack.description,path,body));
}
await writeFile(new URL('../docs/packs/index.html', import.meta.url),page('Ready-made AI agent teams','Find a team for writing, coding, research, studying or your next job. Install a pack in Forge and customize it for your work.','/packs/',`<div class="pack-grid">${packs.map(p=>`<article><h2><a href="/packs/${p.slug}/">${escape(p.name)}</a></h2><p>${escape(p.description)}</p><p>${p.agents.length} ${p.agents.length === 1 ? 'agent' : 'agents'} · ${escape(p.agents.map(a=>a.name).join(', '))}</p></article>`).join('')}</div>`));
await writeFile(new URL('../docs/sitemap.xml',import.meta.url),`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${paths.map(p=>`<url><loc>${origin}${p}</loc></url>`).join('')}</urlset>\n`);
await writeFile(new URL('../docs/robots.txt',import.meta.url),`User-agent: *\nAllow: /\nSitemap: ${origin}/sitemap.xml\n`);
for (const path of paths) {
 const html = await readFile(new URL(`../docs${path}index.html`,import.meta.url),'utf8');
 assert.ok(html.includes(`rel="canonical" href="${origin}${path}"`),path);
 assert.ok(html.includes('<h1>'),path);
}
console.log(`Verified ${paths.length} discoverable pages.`);
