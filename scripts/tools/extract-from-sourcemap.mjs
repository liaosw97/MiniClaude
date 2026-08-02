import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const mapPath = process.argv[2];
const outDir = process.argv[3] ?? '.extracted';
const nameFilter = process.argv[4]; // optional substring filter

const raw = readFileSync(mapPath, 'utf8');
console.error(`Parsing ${(raw.length / 1024 / 1024).toFixed(1)} MB map…`);
const map = JSON.parse(raw);

const sources = map.sources ?? [];
const contents = map.sourcesContent ?? [];
mkdirSyncSafe(outDir);

let matched = 0;
for (let i = 0; i < sources.length; i++) {
    const src = sources[i] ?? '';
    if (nameFilter && !src.includes(nameFilter)) continue;
    const content = contents[i];
    if (content === undefined) continue;
    // Normalize path: strip leading ../ and webpack-ish prefixes, keep relative.
    const rel = src
        .replace(/\\/g, '/')
        .replace(/^.*?claude_code_src\//, '')
        .replace(/^\.\.\//g, '');
    const outPath = `${outDir}/${rel}`;
    mkdirSyncSafe(outPath.slice(0, outPath.lastIndexOf('/')));
    writeFileSync(outPath, content);
    matched++;
    console.error(`Extracted ${rel} (${content.length} chars)`);
}

console.log(`MATCHED=${matched}`);

function mkdirSyncSafe(dir) {
    try {
        mkdirSync(dir, { recursive: true });
    } catch {}
}
