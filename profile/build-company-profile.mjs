/**
 * Builds a landscape PPT-style Paramount corporate profile (HTML + PDF) from CMS content.
 * Usage: node scripts/build-company-profile.mjs
 *
 * Env overrides (used by the ERP backend download path):
 *   PROFILE_CONTENT_FILE  – JSON file with published CMS `content` object
 *   PROFILE_OUT_DIR       – output folder for HTML + PDF
 *   PROFILE_PUBLIC_DIR    – folder with logo.webp / logo1.png / awardimages
 *   PROFILE_SKIP_ERP_COPY – set to 1 to skip copying into backend/assets
 *
 * The API image is built from the backend repo only. Keep backend/profile/build-company-profile.mjs
 * and backend/profile/public (logo.webp + awardimages) in step with this file.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { copyFile, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const outDir = process.env.PROFILE_OUT_DIR
  ? path.resolve(process.env.PROFILE_OUT_DIR)
  : path.join(root, "company-profile");
const publicDir = process.env.PROFILE_PUBLIC_DIR
  ? path.resolve(process.env.PROFILE_PUBLIC_DIR)
  : path.join(root, "public");
const snapshotPath = path.join(__dirname, "cms-content-snapshot.json");
const imgDir = path.join(outDir, "img-cache");

/** Remote URL -> local file:// URL used in the printed HTML. */
const localImages = new Map();

const strip = (t = "") => String(t).replace(/\*([^*]+)\*/g, "$1").replace(/\n+/g, " ").trim();
const esc = (t = "") =>
  String(t)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
const rich = (t = "") =>
  esc(t)
    .replace(/\n/g, "<br>")
    .replace(/\*([^*]+)\*/g, "<em>$1</em>");

/** Slide-sized JPEG for the PDF. Local caching keeps Render fast; width/quality stay high for print. */
const forSlide = (url = "") => {
  const u = String(url || "");
  if (!u.startsWith("http")) return u;
  const mark = "/upload/";
  const at = u.indexOf(mark);
  if (!u.includes("res.cloudinary.com") || at === -1) return u;
  if (u.includes("/upload/w_")) return u;
  return `${u.slice(0, at + mark.length)}w_1800,c_limit,q_auto:best,f_jpg/${u.slice(at + mark.length)}`;
};

/** Prefer a pre-downloaded local file so Chrome never waits on the network while printing. */
const slide = (url = "") => {
  const key = forSlide(url);
  return esc(localImages.get(key) || localImages.get(String(url || "")) || key);
};

function collectRemoteUrls(content) {
  const found = new Set();
  const add = (u) => {
    if (typeof u !== "string" || !u.startsWith("http")) return;
    if (u.includes("res.cloudinary.com") || /\.(png|jpe?g|webp|gif)(\?|#|$)/i.test(u)) found.add(u);
  };
  const walk = (v) => {
    if (!v) return;
    if (typeof v === "string") return add(v);
    if (Array.isArray(v)) return v.forEach(walk);
    if (typeof v === "object") Object.values(v).forEach(walk);
  };
  walk(content);
  return [...found];
}

async function prefetchImages(urls) {
  await mkdir(imgDir, { recursive: true });
  const unique = [...new Set(urls.map(forSlide).filter((u) => u.startsWith("http")))];
  console.log(`Caching ${unique.length} images for the PDF…`);
  let i = 0;
  const workers = Array.from({ length: Math.min(8, unique.length) }, async () => {
    while (i < unique.length) {
      const url = unique[i++];
      const id = createHash("sha1").update(url).digest("hex").slice(0, 16);
      const file = path.join(imgDir, `${id}.jpg`);
      try {
        if (!existsSync(file)) {
          const res = await fetch(url, { signal: AbortSignal.timeout(25000) });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          await writeFile(file, Buffer.from(await res.arrayBuffer()));
        }
        localImages.set(url, pathToFileURL(file).href);
      } catch (err) {
        console.warn(`Image cache failed (${url}): ${err.message}`);
        localImages.set(url, url);
      }
    }
  });
  await Promise.all(workers);
}

const page = (inner, cls = "") => `<section class="slide ${cls}">${inner}</section>`;

function foot(n, total, logoSrc) {
  return `<div class="foot"><span class="foot-brand"><img src="${logoSrc}" alt="Paramount" /></span><span>${n} / ${total}</span></div>`;
}

function head(eyebrow, title, lead = "") {
  return `<header class="head">
    ${eyebrow ? `<p class="eyebrow">${esc(eyebrow)}</p>` : ""}
    <h2>${rich(title)}</h2>
    ${lead ? `<p class="lead">${esc(strip(lead))}</p>` : ""}
  </header>`;
}

function chunk(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

function galleryClass(n) {
  if (n <= 1) return "g1";
  if (n === 2) return "g2";
  if (n === 3) return "g3";
  if (n === 4) return "g4";
  if (n <= 6) return "g6";
  if (n <= 8) return "g8";
  if (n <= 9) return "g9";
  if (n <= 12) return "g12";
  return "g15";
}

async function loadContent() {
  if (process.env.PROFILE_CONTENT_FILE) {
    const raw = await readFile(path.resolve(process.env.PROFILE_CONTENT_FILE), "utf8");
    const parsed = JSON.parse(raw.replace(/^\uFEFF/, ""));
    return parsed.content ?? parsed.data?.content ?? parsed;
  }
  try {
    const raw = await readFile(snapshotPath, "utf8");
    return JSON.parse(raw.replace(/^\uFEFF/, "")).data.content;
  } catch {
    const res = await fetch("http://localhost:4000/api/v1/public/content");
    if (!res.ok) throw new Error(`CMS API ${res.status}`);
    const json = await res.json();
    await writeFile(snapshotPath, JSON.stringify(json));
    return json.data.content;
  }
}

const onRender = Boolean(process.env.RENDER || process.env.RENDER_EXTERNAL_URL || process.env.PROFILE_LOW_MEM === "1");

function findChrome() {
  return [
    process.env.CHROME_PATH,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
  ]
    .filter(Boolean)
    .find((p) => existsSync(p));
}

async function loadBrowserDeps() {
  try {
    const chromiumMod = await import("@sparticuz/chromium");
    const puppeteerMod = await import("puppeteer-core");
    return {
      chromium: chromiumMod.default ?? chromiumMod,
      puppeteer: puppeteerMod.default ?? puppeteerMod,
    };
  } catch {
    const root = path.resolve(__dirname, "../../backend/node_modules");
    const chromiumMod = await import(pathToFileURL(path.join(root, "@sparticuz/chromium/build/index.js")).href);
    const puppeteerMod = await import(pathToFileURL(path.join(root, "puppeteer-core/lib/esm/puppeteer/puppeteer-core.js")).href);
    return {
      chromium: chromiumMod.default ?? chromiumMod,
      puppeteer: puppeteerMod.default ?? puppeteerMod,
    };
  }
}

/** Render often has no system Chrome. @sparticuz/chromium ships a binary that works there. */
async function printWithPuppeteer(htmlPath, pdfPath) {
  const { chromium, puppeteer } = await loadBrowserDeps();
  if (typeof chromium.setGraphicsMode === "function") chromium.setGraphicsMode(false);
  const browser = await puppeteer.launch({
    args: [...chromium.args, "--disable-dev-shm-usage", "--no-sandbox", "--allow-file-access-from-files"],
    defaultViewport: { width: 1280, height: 720 },
    executablePath: await chromium.executablePath(),
    headless: true,
  });
  try {
    const page = await browser.newPage();
    page.setDefaultNavigationTimeout(60000);
    await page.goto(pathToFileURL(htmlPath).href, { waitUntil: "load", timeout: 60000 });
    await page.pdf({
      path: pdfPath,
      width: "338.67mm",
      height: "190.5mm",
      printBackground: true,
      preferCSSPageSize: true,
      margin: { top: "0", right: "0", bottom: "0", left: "0" },
    });
  } finally {
    await browser.close().catch(() => {});
  }
  if (!existsSync(pdfPath) || statSync(pdfPath).size < 1000) {
    throw new Error("Chromium finished but the PDF was empty");
  }
}

async function printWithSystemChrome(chrome, htmlPath, pdfPath) {
  await new Promise((resolve, reject) => {
    const child = spawn(
      chrome,
      [
        "--headless=new",
        "--disable-gpu",
        "--no-sandbox",
        "--disable-dev-shm-usage",
        "--disable-extensions",
        "--disable-background-networking",
        "--renderer-process-limit=1",
        "--allow-file-access-from-files",
        "--no-pdf-header-footer",
        ...(onRender ? ["--single-process", "--js-flags=--max-old-space-size=192"] : []),
        `--print-to-pdf=${pdfPath}`,
        pathToFileURL(htmlPath).href,
      ],
      { stdio: "ignore" },
    );
    let settled = false;
    const finish = (fn) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(() => reject(new Error("Chrome timed out while creating the PDF")));
    }, onRender ? 90000 : 120000);
    child.on("error", (err) => finish(() => reject(err)));
    child.on("close", (code) =>
      finish(() => {
        if (code === 0 && existsSync(pdfPath) && statSync(pdfPath).size > 1000) resolve();
        else reject(new Error(code === 0 ? "Chrome finished but the PDF was empty" : `chrome exited ${code}`));
      }),
    );
  });
}

async function printPdf(htmlPath, pdfPath) {
  // On Render prefer the bundled Chromium; local Windows prefers installed Chrome/Edge.
  if (onRender) {
    try {
      await printWithPuppeteer(htmlPath, pdfPath);
      return;
    } catch (err) {
      const system = findChrome();
      if (!system) throw err;
      console.warn(`Bundled Chromium failed (${err.message}); trying system Chrome`);
    }
  }
  const system = findChrome();
  if (system) {
    await printWithSystemChrome(system, htmlPath, pdfPath);
    return;
  }
  await printWithPuppeteer(htmlPath, pdfPath);
}

async function loadPdfLib() {
  try {
    return await import("pdf-lib");
  } catch {
    const alt = path.resolve(__dirname, "../../backend/node_modules/pdf-lib/es/index.js");
    return import(pathToFileURL(alt).href);
  }
}

async function mergePdfFiles(partPaths, pdfPath) {
  const { PDFDocument } = await loadPdfLib();
  const merged = await PDFDocument.create();
  for (const part of partPaths) {
    const doc = await PDFDocument.load(await readFile(part));
    const pages = await merged.copyPages(doc, doc.getPageIndices());
    pages.forEach((p) => merged.addPage(p));
  }
  await writeFile(pdfPath, await merged.save());
}

const c = await loadContent();
await mkdir(outDir, { recursive: true });
await prefetchImages(collectRemoteUrls(c));

const projects = (c.projects?.items || []).filter((p) => p.visible !== false);
const services = (c.services?.items || []).filter((s) => s.visible !== false);
const partners = (c.partners?.items || []).filter((p) => p.visible !== false);
const track = (c.projects?.track?.items || []).filter((r) => r.project);
const reasons = c.industries?.reasons || [];
const industries = c.industries?.items || [];
const processSteps = c.services?.process || [];
const values = c.about?.values || [];
const stats = c.about?.stats || [];
const contact = c.contact || {};
const branches = (contact.branches || []).filter((b) => b.visible !== false && b.name);
const catLabel = (v) => c.projects?.categories?.find((x) => x.value === v)?.label || v || "";
const areaFmt = (a) => (a ? `${Number(a).toLocaleString("en-IN")} sq.ft` : "—");

const logo = pathToFileURL(path.join(publicDir, "logo.webp")).href;
const awards = ["award1.jpeg", "award2.webp", "award3.webp", "award4.webp"].map((n) =>
  pathToFileURL(path.join(publicDir, "awardimages", n)).href,
);

const slides = [];

// 1 Cover — full bleed dark
slides.push(
  page(
    `<div class="cover">
      <div class="cover-bar">
        <img src="${logo}" alt="Paramount" />
        <span>CORPORATE PROFILE</span>
      </div>
      <div class="cover-main">
        <p class="eyebrow light">COMMERCIAL FIT-OUT · CONSTRUCTION · DECOR</p>
        <h1>Paramount<br>Construction<br>&amp; Decor</h1>
        <p class="cover-tag">Pan-India &amp; international interior fit-out partner — healthcare, hospitality, education, airports, corporate, defence &amp; government.</p>
        <div class="cover-kpis">
          <div><b>10+</b><i>Years</i></div>
          <div><b>${projects.length}</b><i>Featured Projects</i></div>
          <div><b>${track.length}+</b><i>Track Record</i></div>
          <div><b>${esc(c.projects?.track?.totalValue || "₹32+ Cr")}</b><i>Listed Value</i></div>
        </div>
      </div>
      <div class="cover-bottom">paramountconstructions.co.in · Ghaziabad · Delhi NCR · Pan-India · Nepal</div>
    </div>`,
    "dark fill",
  ),
);

// 2 Contents
slides.push(
  page(`
    <div class="fill-pad">
      ${head("CONTENTS", "What's *Inside*")}
      <div class="toc-grid">
        ${[
          ["01", "Company Snapshot"],
          ["02", "About Paramount"],
          ["03", "Vision · Mission · Values"],
          ["04", "Reach"],
          ["05", "Why Paramount"],
          ["06", "Services"],
          ["07", "Process"],
          ["08", "Industries"],
          ["09", "Clients & Partners"],
          ["10", "Track Record"],
          ["11", "Project Portfolio"],
          ["12", "Awards"],
          ["13", "Contact"],
        ]
          .map(([n, t]) => `<div class="toc-item"><b>${n}</b><span>${esc(t)}</span></div>`)
          .join("")}
      </div>
    </div>`, "fill"),
);

// 3 Snapshot
slides.push(
  page(`
    <div class="fill-pad">
      ${head("AT A GLANCE", "Company *Snapshot*")}
      <div class="kpi-grid">
        ${(stats.length
          ? stats
          : [
              { value: "10", suffix: "+", label: "Years of Experience" },
              { value: "06", suffix: "", label: "Industry Segments" },
              { value: "01", suffix: "", label: "Point of Contact" },
              { value: "100", suffix: "%", label: "Quality Focus" },
            ]
        )
          .map(
            (s) => `<div class="kpi"><b>${esc(s.value)}${esc(s.suffix || "")}</b><span>${esc(s.label)}</span></div>`,
          )
          .join("")}
        ${(c.about?.reach?.points || [])
          .filter((p) => p.value || p.label)
          .map((p) => `<div class="kpi"><b>${esc(p.value || "")}</b><span>${esc(p.label || "")}</span></div>`)
          .join("")}
      </div>
      <div class="fact-strip">
        <div><i>HQ</i><b>Ghaziabad, U.P.</b></div>
        <div><i>Branches</i><b>${esc(branches.map((b) => b.name.replace(/ Branch$/, "")).join(" · ") || "Faridabad · Delhi")}</b></div>
        <div><i>Focus</i><b>Interior fit-out &amp; construction</b></div>
        <div><i>Partners</i><b>L&amp;T · NBCC · MES · DLF</b></div>
      </div>
    </div>`, "fill"),
);

// 4 About — split text + photos fill
const aboutParas = c.about?.paragraphs || c.home?.about?.paragraphs || [];
const aboutImgs = c.about?.images || [];
slides.push(
  page(`
    <div class="split fill">
      <div class="split-l pad">
        ${head("WHO WE ARE", "About *Paramount*")}
        <p class="deck">${esc(strip(c.about?.hero?.lead || aboutParas[0] || ""))}</p>
        ${aboutParas.map((p) => `<p class="body">${esc(strip(p))}</p>`).join("")}
        <div class="pill">${esc(strip(c.about?.heading || "One point of accountability, concept to handover."))}</div>
      </div>
      <div class="split-r photos-stack">
        ${aboutImgs
          .slice(0, 3)
          .map((img) => `<figure><img src="${slide(img.src)}" alt="${esc(img.alt || "")}" /></figure>`)
          .join("")}
      </div>
    </div>`, "fill"),
);

// 5 Values
slides.push(
  page(`
    <div class="fill-pad">
      ${head("FOUNDATION", "Vision · Mission · *Values*")}
      <div class="value-grid">
        ${values
          .map((v) => `<div class="value"><h3>${esc(v.title)}</h3><p>${esc(v.text)}</p></div>`)
          .join("")}
      </div>
    </div>`, "fill"),
);

// 6 Reach
const reach = c.about?.reach || {};
slides.push(
  page(`
    <div class="fill-pad">
      ${head(reach.eyebrow || "PAN-INDIA · INTERNATIONAL", reach.title || "Delivering across India, *and beyond*")}
      <p class="deck">${esc(strip(reach.text || ""))}</p>
      <div class="reach-grid">
        ${(reach.points || [])
          .map((p) => `<div class="reach"><b>${esc(p.value)}</b><span>${esc(p.label)}</span></div>`)
          .join("")}
      </div>
      <div class="banner">
        <div>
          <p class="eyebrow">FEATURED INTERNATIONAL</p>
          <h3>Nepal Police Academy</h3>
          <p>${esc(reach.featuredNote || "International · Under construction")}</p>
        </div>
      </div>
    </div>`, "fill"),
);

// 7 Why
slides.push(
  page(`
    <div class="fill-pad">
      ${head("WHY PARAMOUNT", "Reasons clients *stay*")}
      <div class="why-grid">
        ${reasons
          .map(
            (r, i) => `<div class="why"><span>${String(i + 1).padStart(2, "0")}</span><h3>${esc(r.title)}</h3><p>${esc(r.text)}</p></div>`,
          )
          .join("")}
      </div>
    </div>`, "fill"),
);

// 8 Services — dense two columns filling page
slides.push(
  page(`
    <div class="fill-pad">
      ${head("CAPABILITIES", "What we *deliver*")}
      <div class="svc-grid">
        ${services
          .map(
            (s, i) => `<div class="svc"><span>${String(i + 1).padStart(2, "0")}</span><div><h3>${esc(s.title)}</h3><p>${esc(s.desc || "")}</p></div></div>`,
          )
          .join("")}
      </div>
    </div>`, "fill"),
);

// 9 Process
slides.push(
  page(`
    <div class="fill-pad">
      ${head("METHOD", "A process built for *certainty*")}
      <div class="process">
        ${processSteps
          .map(
            (s, i) => `<div class="step"><span>${String(i + 1).padStart(2, "0")}</span><h3>${esc(s.title)}</h3><p>${esc(s.text)}</p></div>`,
          )
          .join("")}
      </div>
    </div>`, "fill"),
);

// 10 Industries
slides.push(
  page(`
    <div class="fill-pad tight">
      ${head("SECTORS", "Industries we *serve*")}
      <div class="ind-grid">
        ${industries
          .map(
            (ind) => `<div class="ind">${ind.img ? `<img src="${slide(ind.img)}" alt="" />` : ""}<div><h3>${esc(ind.title)}</h3><p>${esc(ind.text)}</p></div></div>`,
          )
          .join("")}
      </div>
    </div>`, "fill"),
);

// 11 Partners — chunk so every logo fits fully on the slide
chunk(partners, 6).forEach((group, idx) => {
  slides.push(
    page(`
      <div class="fill-pad">
        ${head("TRUST", idx === 0 ? "Clients &* Partners*" : "Clients & partners — *continued*")}
        <div class="logo-grid">
          ${group
            .map(
              (p) => `<div class="logo-card">
                <div class="logo-card-img">${p.logo ? `<img src="${slide(p.logo)}" alt="${esc(p.name)}" />` : `<b>${esc(p.name)}</b>`}</div>
                <span>${esc(p.name)}</span>
              </div>`,
            )
            .join("")}
        </div>
        ${idx === 0 ? `<div class="fact-strip"><div><i>Also engaged with</i><b>MES · NBCC · CBRE · Hospital &amp; hospitality brands</b></div></div>` : ""}
      </div>`, "fill"),
  );
});

// Same row count on every track page. Rows stay packed; extra space stays under the list.
const trackPages = chunk(track, 11);
let trackShown = 0;
trackPages.forEach((rows, idx) => {
  const start = trackShown;
  trackShown += rows.length;
  slides.push(
    page(`
      <div class="fill-pad tight">
        ${head("TRACK RECORD", idx === 0 ? "Projects *delivered*" : "Track record — *continued*")}
        ${idx === 0 ? `<p class="deck short">Listed value <b>${esc(c.projects?.track?.totalValue || "")}</b> · ${track.length} entries</p>` : ""}
        <table class="track">
          <thead><tr><th>#</th><th>Project</th><th>Client</th><th>Location</th><th>Area</th><th>Scope</th></tr></thead>
          <tbody>
            ${rows
              .map(
                (r, i) => `<tr><td>${start + i + 1}</td><td>${esc(r.project)}</td><td>${esc(r.client || "—")}</td><td>${esc(r.location || "—")}</td><td>${esc(areaFmt(r.area))}</td><td>${esc(r.scope || "—")}</td></tr>`,
              )
              .join("")}
          </tbody>
        </table>
      </div>`, "fill"),
  );
});

// Portfolio divider
slides.push(
  page(
    `<div class="divider">
      <p class="eyebrow light">PORTFOLIO</p>
      <h1>Selected<br>Projects</h1>
      <p>${projects.length} featured works — one project per slide, with full photo galleries</p>
    </div>`,
    "dark fill",
  ),
);

// Each project: overview slide + gallery slide(s)
for (const [pi, p] of projects.entries()) {
  const imgs = [p.img, ...(p.gallery || [])].filter((u, i, a) => u && a.indexOf(u) === i);
  const badges = [catLabel(p.cat), p.international ? "International" : "", p.ongoing ? "Under construction" : "", p.location || ""].filter(Boolean);

  slides.push(
    page(`
      <div class="proj fill">
        <div class="proj-visual">
          ${p.img ? `<img src="${slide(p.img)}" alt="${esc(p.alt || p.title)}" />` : ""}
          <div class="proj-index">PROJECT ${String(pi + 1).padStart(2, "0")} / ${String(projects.length).padStart(2, "0")}</div>
        </div>
        <div class="proj-copy pad">
          <div class="badges">${badges.map((b) => `<span>${esc(b)}</span>`).join("")}</div>
          <h2>${esc(p.title)}</h2>
          <p class="deck">${esc(p.summary || p.text || "")}</p>
          <div class="meta">
            ${p.client ? `<div><i>Client</i><b>${esc(p.client)}</b></div>` : ""}
            ${p.location ? `<div><i>Location</i><b>${esc(p.location)}</b></div>` : ""}
            ${p.area ? `<div><i>Area</i><b>${esc(p.area)}</b></div>` : ""}
            ${p.value ? `<div><i>Value</i><b>${esc(p.value)}</b></div>` : ""}
          </div>
          ${p.scope?.length ? `<ul class="scope">${p.scope.map((s) => `<li>${esc(s)}</li>`).join("")}</ul>` : ""}
          ${p.approach ? `<div class="approach"><h3>Approach</h3><p>${esc(p.approach)}</p></div>` : ""}
        </div>
      </div>`, "fill"),
  );

  // Gallery pages — fill entire slide, chunk large galleries
  const perSlide = imgs.length <= 8 ? imgs.length : imgs.length <= 12 ? 12 : 12;
  chunk(imgs, Math.max(perSlide, 1) || 1).forEach((group, gi) => {
    if (!group.length) return;
    slides.push(
      page(`
        <div class="gallery-slide fill">
          <div class="gallery-top">
            <div>
              <p class="eyebrow">PROJECT GALLERY</p>
              <h3>${esc(p.title)}</h3>
            </div>
            <span>${gi + 1}/${Math.ceil(imgs.length / Math.max(perSlide, 1))} · ${imgs.length} photos</span>
          </div>
          <div class="gallery ${galleryClass(group.length)}">
            ${group.map((src) => `<figure><img src="${slide(src)}" alt="" /></figure>`).join("")}
          </div>
        </div>`, "fill"),
    );
  });
}

// Awards
slides.push(
  page(`
    <div class="fill-pad">
      ${head("RECOGNITION", "Awards &* Certifications*")}
      <div class="award-grid">
        ${awards.map((src, i) => `<figure><img src="${src}" alt="Award ${i + 1}" /></figure>`).join("")}
      </div>
    </div>`, "fill"),
);

// Contact
slides.push(
  page(`
    <div class="fill-pad contact">
      ${head("GET IN TOUCH", "Let's build *together*")}
      <div class="contact-grid">
        <div class="contact-card">
          <h3>${esc(contact.addressLabel || "Registered Office")}</h3>
          <p>${(contact.address || []).map(esc).join("<br>")}</p>
          ${branches
            .map(
              (b) => `<h3>${esc(b.name)}</h3><p>${esc(String(b.address || "").replace(/\n/g, ", "))}${b.phone ? `<br>${esc(b.phone)}` : ""}</p>`,
            )
            .join("")}
        </div>
        <div class="contact-card">
          <h3>Contact</h3>
          <p class="big">${esc(contact.phone || "")}<br>${esc(contact.email || "")}</p>
          <h3>Hours</h3>
          <p>${(contact.hours || []).map(esc).join("<br>")}</p>
          <h3>Web</h3>
          <p class="big">paramountconstructions.co.in</p>
        </div>
        <div class="contact-card cta">
          <img src="${logo}" alt="Paramount" />
          <p>Share the brief, drawings or intent — we'll return with scope, approach and programme.</p>
        </div>
      </div>
    </div>`, "fill"),
);

const total = slides.length;
const stamped = slides.map((html, i) => html.replace("</section>", `${foot(i + 1, total, logo)}</section>`));

const css = `
  /* Widescreen PPT slide: 16:9 */
  @page { size: 338.67mm 190.5mm; margin: 0; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; background: #222; color: #161513;
    font-family: "Segoe UI", Calibri, Arial, sans-serif; }
  em { font-style: italic; color: #E31C23; font-family: Georgia, "Times New Roman", serif; }
  img { display: block; max-width: 100%; }

  .slide {
    width: 338.67mm; height: 190.5mm; margin: 0 auto 6mm;
    background: #F7F3EC; position: relative; overflow: hidden;
    page-break-after: always; break-after: page;
  }
  .slide.dark { background: #161513; color: #F7F3EC; }
  .slide.dark em { color: #ff6b6b; }
  .slide.fill { display: flex; flex-direction: column; }
  @media print {
    body { background: #fff; }
    .slide { margin: 0; box-shadow: none; }
  }

  .foot {
    position: absolute; left: 0; right: 0; bottom: 0; height: 9mm;
    padding: 0 10mm; display: flex; align-items: center; justify-content: space-between;
    font-size: 8px; letter-spacing: .16em; text-transform: uppercase; color: #9A9287;
    background: linear-gradient(transparent, rgba(0,0,0,.04));
    z-index: 5;
  }
  .dark .foot { color: #7a7368; background: none; }
  .foot-brand { display: inline-flex; align-items: center; }
  .foot-brand img {
    height: 5.5mm; width: auto; max-width: 42mm; object-fit: contain;
    background: #fff; padding: 0.7mm 1.4mm; border-radius: 1px;
  }

  .fill-pad { flex: 1; padding: 10mm 12mm 12mm; display: flex; flex-direction: column; min-height: 0; }
  .fill-pad.tight { padding: 8mm 10mm 11mm; }
  .pad { padding: 10mm 12mm 12mm; }

  /* Type: slide titles 34px · card titles 16px · body, leads and lists 15px */
  .head { margin-bottom: 6mm; }
  .eyebrow { margin: 0 0 3mm; font-size: 12px; font-weight: 700; letter-spacing: .22em; text-transform: uppercase; color: #E31C23; }
  .eyebrow.light { color: #ff8a8a; }
  .head h2 { margin: 0; font-family: Georgia, serif; font-weight: 500; font-size: 34px; letter-spacing: -.02em; line-height: 1.1; }
  .lead, .deck { margin: 3mm 0 3.5mm; font-size: 16px; line-height: 1.5; color: #4a453e; max-width: 260mm; }
  .deck.short { margin-bottom: 3mm; }
  .dark .deck { color: #cfc8bc; }
  .body { margin: 0 0 3.5mm; font-size: 16px; line-height: 1.5; color: #4a453e; }

  /* Cover */
  .cover { flex: 1; display: flex; flex-direction: column; padding: 12mm 14mm 14mm; }
  .cover-bar { display: flex; align-items: center; justify-content: space-between; }
  .cover-bar img { height: 14mm; background: #fff; padding: 2mm 3mm; border-radius: 2px; }
  .cover-bar span { letter-spacing: .35em; font-size: 11px; color: #9A9287; }
  .cover-main { flex: 1; display: flex; flex-direction: column; justify-content: center; }
  .cover-main h1 { margin: 2mm 0 5mm; font-family: Georgia, serif; font-weight: 500; font-size: 58px; line-height: 1.02; }
  .cover-tag { margin: 0; max-width: 220mm; font-size: 16px; line-height: 1.45; color: #cfc8bc; }
  .cover-kpis { display: grid; grid-template-columns: repeat(4, 1fr); gap: 4mm; margin-top: 10mm; }
  .cover-kpis div { border-top: 1px solid rgba(247,243,236,.22); padding-top: 3mm; }
  .cover-kpis b { display: block; font-family: Georgia, serif; font-size: 26px; font-weight: 500; }
  .cover-kpis i { font-style: normal; font-size: 10px; letter-spacing: .12em; text-transform: uppercase; color: #9A9287; }
  .cover-bottom { font-size: 10px; letter-spacing: .18em; text-transform: uppercase; color: #7a7368; }

  .toc-grid { flex: 1; display: grid; grid-template-columns: 1fr 1fr; gap: 0 14mm; align-content: stretch; }
  .toc-item { display: flex; gap: 4mm; align-items: center; border-bottom: 1px solid rgba(22,21,19,.12); padding: 3.2mm 0; }
  .toc-item b { color: #E31C23; letter-spacing: .14em; font-size: 13px; width: 12mm; }
  .toc-item span { font-size: 17px; }

  .kpi-grid { flex: 1; display: grid; grid-template-columns: repeat(3, 1fr); gap: 4mm; }
  .kpi { background: #fff; border: 1px solid rgba(22,21,19,.1); padding: 6mm; display: flex; flex-direction: column; justify-content: center; }
  .kpi b { font-family: Georgia, serif; font-size: 36px; font-weight: 500; line-height: 1; color: #161513; }
  .kpi span { margin-top: 3mm; font-size: 15px; line-height: 1.4; color: #4a453e; }
  .fact-strip { display: grid; grid-template-columns: repeat(4, 1fr); gap: 3mm; margin-top: 5mm; }
  .fact-strip > div { background: #fff; border-top: 3px solid #39422F; padding: 3.5mm 4mm; }
  .fact-strip i { display: block; font-style: normal; font-size: 11px; letter-spacing: .14em; text-transform: uppercase; color: #9A9287; }
  .fact-strip b { font-size: 15px; line-height: 1.35; }

  .split { display: grid; grid-template-columns: 1.05fr .95fr; flex: 1; min-height: 0; }
  .split-l { display: flex; flex-direction: column; }
  .photos-stack {
    display: grid; grid-template-columns: 1fr 1fr; grid-template-rows: 1.14fr 1fr;
    min-height: 0; gap: 2mm; padding: 0 0 10mm; background: #F7F3EC;
  }
  .photos-stack figure:first-child { grid-column: 1 / -1; }
  .photos-stack figure { margin: 0; min-height: 0; overflow: hidden; background: #efe8dc; }
  .photos-stack img { width: 100%; height: 100%; object-fit: cover; object-position: center; display: block; }
  .pill { margin-top: auto; background: #39422F; color: #F7F3EC; padding: 4mm 5mm; font-family: Georgia, serif; font-size: 15px; }

  .value-grid { flex: 1; display: grid; grid-template-columns: 1fr 1fr; gap: 4mm; }
  .value { background: #fff; border-top: 4px solid #39422F; padding: 7mm; display: flex; flex-direction: column; justify-content: center; }
  .value h3 { margin: 0 0 3mm; font-family: Georgia, serif; font-size: 22px; font-weight: 500; }
  .value p { margin: 0; font-size: 16px; line-height: 1.5; color: #4a453e; }

  .reach-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 4mm; flex: 1; }
  .reach { background: #fff; border: 1px solid rgba(22,21,19,.1); padding: 8mm 6mm; display: flex; flex-direction: column; justify-content: center; }
  .reach b { font-family: Georgia, serif; font-size: 28px; color: #E31C23; font-weight: 500; }
  .reach span { margin-top: 3mm; font-size: 16px; line-height: 1.4; color: #4a453e; }
  .banner { margin-top: 5mm; background: #161513; color: #F7F3EC; padding: 6mm 7mm; }
  .banner h3 { margin: 2mm 0; font-family: Georgia, serif; font-size: 22px; font-weight: 500; }
  .banner p { margin: 0; font-size: 16px; line-height: 1.45; color: #cfc8bc; }

  .why-grid { flex: 1; display: grid; grid-template-columns: repeat(4, 1fr); grid-template-rows: 1fr 1fr; gap: 3.5mm; }
  .why { background: #fff; border: 1px solid rgba(22,21,19,.1); padding: 4.5mm; display: flex; flex-direction: column; }
  .why span { color: #E31C23; font-size: 12px; font-weight: 700; letter-spacing: .14em; }
  .why h3 { margin: 2mm 0; font-size: 16px; font-weight: 650; line-height: 1.25; }
  .why p { margin: 0; font-size: 15px; line-height: 1.45; color: #4a453e; }

  .svc-grid { flex: 1; display: grid; grid-template-columns: 1fr 1fr; gap: 3mm; }
  .svc { display: grid; grid-template-columns: 12mm 1fr; gap: 3mm; background: #fff; border: 1px solid rgba(22,21,19,.1); padding: 4mm 5mm; }
  .svc > span { color: #E31C23; font-weight: 700; letter-spacing: .08em; }
  .svc h3 { margin: 0 0 1.5mm; font-size: 16px; font-weight: 650; line-height: 1.25; }
  .svc p { margin: 0; font-size: 15px; line-height: 1.45; color: #4a453e; }

  .process { flex: 1; display: grid; grid-template-columns: repeat(5, 1fr); gap: 3mm; }
  .step { background: #fff; border-top: 4px solid #39422F; padding: 5mm 4mm; display: flex; flex-direction: column; }
  .step span { color: #E31C23; font-size: 12px; font-weight: 700; letter-spacing: .14em; }
  .step h3 { margin: 3mm 0; font-family: Georgia, serif; font-size: 18px; font-weight: 500; line-height: 1.2; }
  .step p { margin: 0; font-size: 15px; line-height: 1.45; color: #4a453e; }

  .ind-grid { flex: 1; display: grid; grid-template-columns: repeat(3, 1fr); gap: 3.5mm; }
  .ind { background: #fff; border: 1px solid rgba(22,21,19,.1); overflow: hidden; display: flex; flex-direction: column; }
  .ind img { width: 100%; height: 42mm; object-fit: cover; }
  .ind div { padding: 3.5mm 4mm; flex: 1; }
  .ind h3 { margin: 0 0 1.5mm; font-size: 16px; font-weight: 650; line-height: 1.25; }
  .ind p { margin: 0; font-size: 15px; line-height: 1.45; color: #4a453e; }

  .logo-grid {
    flex: 1; display: grid; grid-template-columns: repeat(3, 1fr); grid-template-rows: repeat(2, minmax(0, 1fr));
    gap: 4mm; min-height: 0;
  }
  .logo-card {
    background: #fff; border: 1px solid rgba(22,21,19,.1);
    display: flex; flex-direction: column; align-items: center; justify-content: center;
    gap: 2.5mm; padding: 4mm; min-height: 0; overflow: hidden;
  }
  .logo-card-img {
    flex: 1; min-height: 0; width: 100%;
    display: flex; align-items: center; justify-content: center;
  }
  .logo-card-img img,
  .logo-card-img b {
    max-width: 100%; max-height: 100%; width: auto; height: auto;
    object-fit: contain; object-position: center;
  }
  .logo-card-img b { font-size: 16px; text-align: center; }
  .logo-card span { flex: 0 0 auto; font-size: 14px; line-height: 1.3; color: #7C756B; text-align: center; }

  table.track { width: 100%; border-collapse: collapse; border-spacing: 0; font-size: 15px; line-height: 1.35; flex: 0 0 auto; height: auto; align-self: stretch; }
  table.track tr { height: auto; }
  table.track th, table.track td { border-bottom: 1px solid rgba(22,21,19,.12); padding: 2.3mm 2.2mm; text-align: left; vertical-align: middle; height: auto; }
  table.track th { font-size: 12px; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; color: #7C756B; }
  table.track td { font-size: 15px; color: #2a261f; }
  table.track td:first-child { width: 12mm; color: #7C756B; font-variant-numeric: tabular-nums; }

  .divider { flex: 1; display: flex; flex-direction: column; justify-content: center; padding: 14mm; }
  .divider h1 { margin: 2mm 0 5mm; font-family: Georgia, serif; font-weight: 500; font-size: 64px; line-height: 1.02; }
  .divider p { margin: 0; font-size: 16px; color: #cfc8bc; max-width: 200mm; }

  /* Project overview */
  .proj { display: grid; grid-template-columns: 1fr 1fr; flex: 1; min-height: 0; }
  .proj-visual { position: relative; min-height: 0; background: #111; }
  .proj-visual img { width: 100%; height: 100%; object-fit: cover; }
  .proj-index { position: absolute; left: 5mm; bottom: 10mm; background: rgba(22,21,19,.78); color: #F7F3EC; padding: 2mm 3.5mm; font-size: 10px; letter-spacing: .18em; }
  .proj-copy { display: flex; flex-direction: column; align-items: stretch; min-height: 0; overflow: hidden; text-align: left; }
  .proj-copy.pad { padding: 7mm 10mm 8mm; }
  .badges { display: flex; flex-wrap: wrap; gap: 1.5mm; margin: 0 0 2.5mm; }
  .badges span { font-size: 12px; letter-spacing: .06em; text-transform: uppercase; border: 1px solid rgba(22,21,19,.25); padding: 1.2mm 2.5mm; }
  .proj-copy h2 { margin: 0 0 2.5mm; font-family: Georgia, serif; font-weight: 500; font-size: 26px; line-height: 1.15; }
  .proj-copy .deck { margin: 0 0 3mm; max-width: none; font-size: 16px; line-height: 1.45; }
  .meta { display: grid; grid-template-columns: 1fr 1fr; gap: 2.5mm; margin: 0 0 3mm; }
  .meta div { background: #fff; border: 1px solid rgba(22,21,19,.1); padding: 2.5mm 3mm; }
  .meta i { display: block; font-style: normal; font-size: 11px; letter-spacing: .1em; text-transform: uppercase; color: #9A9287; margin-bottom: 1mm; }
  .meta b { font-size: 15px; line-height: 1.35; font-weight: 650; }
  .scope { margin: 0 0 2mm; padding-left: 5mm; font-size: 16px; line-height: 1.45; color: #4a453e; }
  .scope li { margin: 0 0 1.2mm; }
  .approach { margin: 0; }
  .approach h3 { margin: 0 0 1.5mm; font-family: Georgia, serif; font-size: 18px; font-weight: 500; line-height: 1.2; }
  .approach p { margin: 0; font-size: 16px; line-height: 1.45; color: #4a453e; }

  /* Gallery slides — fill the page */
  .gallery-slide { display: flex; flex-direction: column; flex: 1; min-height: 0; padding: 6mm 7mm 10mm; }
  .gallery-top { display: flex; justify-content: space-between; align-items: flex-end; margin-bottom: 3mm; }
  .gallery-top h3 { margin: 1mm 0 0; font-family: Georgia, serif; font-weight: 500; font-size: 22px; }
  .gallery-top span { font-size: 13px; letter-spacing: .1em; text-transform: uppercase; color: #7C756B; }
  .gallery { flex: 1; display: grid; gap: 2.5mm; min-height: 0; }
  .gallery figure { margin: 0; min-height: 0; background: #111; overflow: hidden; }
  .gallery img { width: 100%; height: 100%; object-fit: cover; }
  .gallery.g1 { grid-template-columns: 1fr; }
  .gallery.g2 { grid-template-columns: 1fr 1fr; }
  .gallery.g3 { grid-template-columns: 1.4fr 1fr; grid-template-rows: 1fr 1fr; }
  .gallery.g3 figure:first-child { grid-row: 1 / span 2; }
  .gallery.g4 { grid-template-columns: 1fr 1fr; grid-template-rows: 1fr 1fr; }
  .gallery.g6 { grid-template-columns: repeat(3, 1fr); grid-template-rows: 1fr 1fr; }
  .gallery.g8 { grid-template-columns: repeat(4, 1fr); grid-template-rows: 1fr 1fr; }
  .gallery.g9 { grid-template-columns: repeat(3, 1fr); grid-template-rows: 1fr 1fr 1fr; }
  .gallery.g12 { grid-template-columns: repeat(4, 1fr); grid-template-rows: 1fr 1fr 1fr; }
  .gallery.g15 { grid-template-columns: repeat(5, 1fr); grid-template-rows: 1fr 1fr 1fr; }

  .award-grid { flex: 1; display: grid; grid-template-columns: repeat(4, 1fr); gap: 4mm; min-height: 0; }
  .award-grid figure { margin: 0; background: #fff; border: 1px solid rgba(22,21,19,.1); padding: 3mm; min-height: 0; }
  .award-grid img { width: 100%; height: 100%; object-fit: contain; background: #f3efe6; }

  .contact { }
  .contact .head h2,
  .contact em,
  .contact-card,
  .contact-card h3,
  .contact-card p,
  .contact-card .big,
  .contact-card.cta p { font-family: "Segoe UI", Calibri, Arial, sans-serif; }
  .contact-grid { flex: 1; display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 4mm; }
  .contact-card { background: #fff; border: 1px solid rgba(22,21,19,.1); padding: 6mm; }
  .contact-card h3 { margin: 4mm 0 2mm; font-size: 13px; letter-spacing: .14em; text-transform: uppercase; color: #E31C23; }
  .contact-card h3:first-child { margin-top: 0; }
  .contact-card p { margin: 0; font-size: 16px; line-height: 1.5; }
  .contact-card .big { font-size: 16px; line-height: 1.5; }
  .contact-card.cta { background: #161513; color: #F7F3EC; display: flex; flex-direction: column; justify-content: center; gap: 5mm; }
  .contact-card.cta img { height: 16mm; width: auto; align-self: flex-start; background: #fff; padding: 2mm 3mm; }
  .contact-card.cta p { font-size: 16px; line-height: 1.5; color: #d8d0c4; }
`;

const wrapHtml = (body) => `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Paramount Construction &amp; Decor — Corporate Profile</title>
<style>
${css}
</style>
</head>
<body>
${body}
</body>
</html>`;

const htmlPath = path.join(outDir, "Paramount_Corporate_Profile.html");
const pdfPath = path.join(outDir, "Paramount_Corporate_Profile.pdf");
const html = wrapHtml(stamped.join("\n"));
await writeFile(htmlPath, html, "utf8");
console.log(`Wrote ${htmlPath} (${total} slides, landscape 16:9)`);

// Small batches keep Chromium under Render's memory limit; merge into one PDF afterward.
const batchSize = Math.max(1, Number(process.env.PROFILE_BATCH_SIZE || (process.env.RENDER || process.env.RENDER_EXTERNAL_URL ? 3 : total)));
if (batchSize >= total) {
  await printPdf(htmlPath, pdfPath);
} else {
  const partPaths = [];
  try {
    for (let i = 0; i < stamped.length; i += batchSize) {
      const partHtmlPath = path.join(outDir, `part-${i}.html`);
      const partPdfPath = path.join(outDir, `part-${i}.pdf`);
      await writeFile(partHtmlPath, wrapHtml(stamped.slice(i, i + batchSize).join("\n")), "utf8");
      console.log(`Printing slides ${i + 1}–${Math.min(i + batchSize, total)} / ${total}`);
      await printPdf(partHtmlPath, partPdfPath);
      partPaths.push(partPdfPath);
      await unlink(partHtmlPath).catch(() => {});
    }
    await mergePdfFiles(partPaths, pdfPath);
  } finally {
    await Promise.all(partPaths.map((p) => unlink(p).catch(() => {})));
  }
}
console.log(`Wrote ${pdfPath}`);

if (process.env.PROFILE_SKIP_ERP_COPY !== "1") {
  // Copy into backend assets so ERP Website CMS can download the latest profile.
  const erpAssetDir = path.join(root, "..", "backend", "assets", "company-profile");
  await mkdir(erpAssetDir, { recursive: true });
  const erpPdf = path.join(erpAssetDir, "Paramount_Corporate_Profile.pdf");
  await copyFile(pdfPath, erpPdf);
  console.log(`Copied ${erpPdf}`);
}
