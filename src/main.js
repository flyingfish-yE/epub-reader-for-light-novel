import JSZip from 'jszip';
import './style.css';

const input = document.getElementById('epubInput');
const titleElement = document.getElementById('title');
const chapterElement = document.getElementById('chapter');
const prevBtn = document.getElementById('prevBtn');
const nextBtn = document.getElementById('nextBtn');
const pageInfo = document.getElementById('pageInfo');
const tocBtn = document.getElementById('tocBtn');
const tocList = document.getElementById('tocList');
const imgPanel = document.getElementById('imgPanel');
const widthSlider = document.getElementById('widthSlider');
const widthValue = document.getElementById('widthValue');
const fitBtn = document.getElementById('fitBtn');
const resetBtn = document.getElementById('resetBtn');

let selectedImg = null;

let book = null;
let current = 0;
let loadToken = 0;


// Handle file input change event to open the selected EPUB file
input.addEventListener('change', async () => {
  const file = input.files[0];
  if (!file) return;
  await openEpub(file);
});


// Handle navigation button clicks to show the previous or next chapter
prevBtn.addEventListener('click', () => showChapter(current - 1));
nextBtn.addEventListener('click', () => showChapter(current + 1));
tocBtn.addEventListener('click', () => { tocList.hidden = !tocList.hidden; });
// Navigation buttons
document.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT') return;
  if (e.key === 'ArrowLeft' || e.key === 'a') showChapter(current - 1);
  if (e.key === 'ArrowRight' || e.key === 'd') showChapter(current + 1);
});

// Open an EPUB file, parse its contents, and prepare the book structure
async function openEpub(file) {
  tocList.hidden = true;

  const zip = await JSZip.loadAsync(file);

  const containerXml = await zip.file('META-INF/container.xml').async('string');
  const containerDoc = new DOMParser().parseFromString(containerXml, 'application/xml');
  const opfPath = containerDoc.querySelector('rootfile').getAttribute('full-path');

  const opfFile = await zip.file(opfPath).async('string');
  const opf = new DOMParser().parseFromString(opfFile, 'application/xml');
  titleElement.textContent = opf.querySelector('title').textContent;

  const manifest = new Map();
  let navPath = null;
  let ncxPath = null;
  for (const item of opf.querySelectorAll('manifest item')) {
    const path = resolvePath(opfPath, item.getAttribute('href'));
    manifest.set(item.getAttribute('id'), path);
    const props = (item.getAttribute('properties') || '').split(' ');
    if (props.includes('nav')) navPath = path;
    if (item.getAttribute('media-type') === 'application/x-dtbncx+xml') ncxPath = path;
  }

  const spine = [];
  for (const ref of opf.querySelectorAll('spine itemref')) {
    spine.push(manifest.get(ref.getAttribute('idref')));
  }
  console.log('Spine:', spine);
  console.log('opfPath:', opfPath);

  const tocItems = await parseToc(zip, navPath, ncxPath);
  const toc = [];
  for (const entry of tocItems) {
    const index = spine.indexOf(entry.path);
    if (index !== -1) {
      toc.push({ title: entry.title, index });
    }
  }

  const BookId = `${file.name}-${file.size}`;
  book = { id: BookId, zip, spine, toc };
  renderToc();
  await showChapter(0);
}


// Resolve a relative path based on a base file path
function resolvePath(baseFile, href) {
  href = href.split('#')[0].split('?')[0]; // Remove fragment identifier and query parameters
  const dir = baseFile.slice(0, baseFile.lastIndexOf('/') + 1);
  const out = [];
  for (const seg of (dir + href).split('/')) {
    if (seg === "..") out.pop();
    else if (seg && seg !== '.') out.push(seg);
  }
  return decodeURIComponent(out.join('/'));
}


// Guess the MIME type based on the file extension
function guessType(path) {
  const ext = path.split('.').pop().toLowerCase();
  const types = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp'};
  return types[ext] || 'application/octet-stream';
}


// Create a Blob URL for a file in the EPUB zip
async function blobUrlFor(zip, path) {
  const file = zip.file(path);
  if (!file) return null;
  const buf = await file.async('arraybuffer');
  return URL.createObjectURL(new Blob([buf], { type: guessType(path) }));
}


// Sets of elements to keep or drop when cleaning the DOM tree
const KEEP = new Set(['p', 'div', 'span', 'br', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'em', 'strong', 'b', 'i', 'ruby', 'rt', 'rp', 'rb', 'blockquote', 'ul', 'ol', 'li']);
const DROP = new Set(['script', 'style', 'link', 'meta', 'title', 'head']);


// Create an <img> element with a data-epub-src attribute for lazy loading
function makeImg(basePath, src) {
  const img = document.createElement('img');
  img.setAttribute('data-epub-src', resolvePath(basePath, src));
  return img;
}


// Recursively clean the DOM tree, keeping only relevant elements and converting images to <img> tags with data-epub-src attributes
function clean(node, parent, basePath) {
  if (node.nodeType === Node.TEXT_NODE) {
    parent.appendChild(document.createTextNode(node.nodeValue));
    return;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return;

  const name = node.localName.toLowerCase();
  if (DROP.has(name)) return;

  if (name === 'img') {
    const src = node.getAttribute('src');
    if (src) parent.appendChild(makeImg(basePath, src));
    return;
  }

  if (name === 'svg') {
    const image = node.getElementsByTagNameNS('*', 'image')[0];
    if (!image) return;
    const href = image.getAttribute('xlink:href') || image.getAttribute('href');
    if (href) parent.appendChild(makeImg(basePath, href));
    return;
  }

  let target = parent;
  if (KEEP.has(name)) {
    target = document.createElement(name);
    parent.appendChild(target);
  }
  for (const child of node.childNodes) clean(child, target, basePath);
}


// Load a chapter from the EPUB and return its content as a DOM element
async function loadChapter(zip, path) {
  const text = await zip.file(path).async('string');
  const doc = new DOMParser().parseFromString(text, 'application/xhtml+xml');
  const root = document.createElement('div');
  for (const child of doc.body.childNodes) clean(child, root, path);

  for (const img of root.querySelectorAll('img[data-epub-src]')) {
    const url = await blobUrlFor(zip, img.getAttribute('data-epub-src'));
    if (url) img.src = url;
    else img.remove();
  }
  return root;
}


// Show a specific chapter in the UI
async function showChapter(index) {
  if (!book || index < 0 || index >= book.spine.length) return;
  current = index;
  const token = ++loadToken;
  const chapter = await loadChapter(book.zip, book.spine[index]);
  if (token !== loadToken) return; // Ignore if a new chapter is requested before this one finishes loading
  chapterElement.replaceChildren(chapter);
  // Reset the selected image when changing chapters
  selectedImg = null;
  imgPanel.hidden = true;
  for (const img of chapterElement.querySelectorAll('img[data-epub-src]')) {
    const saved = loadSetting(img);
    if (saved) applySetting(img, saved); // Apply saved settings to images
  }
  pageInfo.textContent = `${index + 1} / ${book.spine.length}`;
  window.scrollTo(0, 0);
  prevBtn.disabled = index === 0;
  nextBtn.disabled = index === book.spine.length - 1;
}


// Render the table of contents in the UI
function renderToc() {
  tocList.replaceChildren();
  for (const entry of book.toc) {
    const li = document.createElement('li');
    li.textContent = entry.title;
    li.addEventListener('click', () => {
      showChapter(entry.index);
      tocList.hidden = true;
    });
    tocList.appendChild(li);
  }
}


// Parse the table of contents from either the navigation document (nav.xhtml) or the NCX file
async function parseToc(zip, navPath, ncxPath) {
  let items = [];
  if (navPath) items = await readNav(zip, navPath);
  if (items.length === 0 && ncxPath) items = await readNcx(zip, ncxPath);
  return items;
}


// Read the navigation document (nav.xhtml) to extract the table of contents
async function readNav(zip, navPath) {
  const file = zip.file(navPath);
  if (!file) return [];
  const doc = new DOMParser().parseFromString(await file.async('string'), 'application/xhtml+xml');
  const navs = [...doc.querySelectorAll('nav')];
  const nav = navs.find(n => n.getAttribute('epub:type') === 'toc') || navs[0];
  const items = [];
  if (!nav) return items;
  for (const a of nav.querySelectorAll('a')) {
    const href = a.getAttribute('href');
    if (href) items.push({ title: a.textContent.trim(), path: resolvePath(navPath, href) });
  }
  return items;
}


// Read the NCX file to extract the table of contents
async function readNcx(zip, ncxPath) {
  const file = zip.file(ncxPath);
  if (!file) return [];
  const doc = new DOMParser().parseFromString(await file.async('string'), 'application/xml');
  const items = [];
  for (const navPoint of doc.querySelectorAll('navPoint')) {
    const navLabel = navPoint.querySelector('navLabel text');
    const content = navPoint.querySelector('content');
    if (navLabel && content) {
      items.push({ title: navLabel.textContent.trim(), path: resolvePath(ncxPath, content.getAttribute('src')) });
    }
  }
  return items;
}

const ALIGN_MARGIN = {
  left: '16px auto 16px 0',
  center: '16px auto',
  right: '16px 0 16px auto'
};

// Apply saved settings to an image element
function settingKey(img) {
  return `imgSetting-${book.id}-${img.getAttribute('data-epub-src')}`;
}

function loadSetting(img) {
  try {
    const raw = localStorage.getItem(settingKey(img));
    return raw ? JSON.parse(raw) : null; // Return null if no settings are found
  } catch (e) {
    return null;
  }
}

function saveSetting(img, setting) {
  localStorage.setItem(settingKey(img), JSON.stringify(setting));
}

function applySetting(img, setting) {
  img.style.width = setting.width + '%';
  img.style.margin = ALIGN_MARGIN[setting.align] || ALIGN_MARGIN.center;
}

// Get the saved settings for an image element, or use default settings if none are found
function getSetting(img) {
  return loadSetting(img) || {
    width: Math.min(100, Math.round(img.clientWidth / chapterElement.clientWidth * 100)),
    align: 'center',
  };
}

function selectImg(img) {
  if (selectedImg) selectedImg.classList.remove('selected');
  selectedImg = img;
  if (!img) {
    imgPanel.hidden = true;
    return;
  }
  img.classList.add('selected');
  const s = getSetting(img);
  widthSlider.value = s.width;
  widthValue.textContent = s.width + '%';
  imgPanel.hidden = false;
}

function updateSelectedImg(changes) {
  if (!selectedImg) return;
  const s = { ...getSetting(selectedImg), ...changes };
  applySetting(selectedImg, s);
  saveSetting(selectedImg, s);
  widthSlider.value = s.width;
  widthValue.textContent = s.width + '%';
}

chapterElement.addEventListener('click', (e) => {
  if (e.target.tagName === 'IMG') selectImg(e.target);
  else selectImg(null);
});

widthSlider.addEventListener('input', () => {
  updateSelectedImg({ width: parseInt(widthSlider.value) });
});

for (const btn of imgPanel.querySelectorAll('[data-align]')) {
  btn.addEventListener('click', () => {
    updateSelectedImg({ align: btn.dataset.align });
  });
}

fitBtn.addEventListener('click', () => {
  if (!selectedImg) return;
  const maxHeight = window.innerHeight * 0.9;
  const ratio = selectedImg.naturalWidth / selectedImg.naturalHeight;
  const percent = Math.round(maxHeight * ratio / chapterElement.clientWidth * 100);
  updateSelectedImg({ width: Math.max(10, Math.min(100, percent)) });
});

resetBtn.addEventListener('click', () => {
  if (!selectedImg) return;
  localStorage.removeItem(settingKey(selectedImg));
  selectedImg.style.width = '';
  selectedImg.style.margin = '';
  selectImg(selectedImg); // Refresh the panel with default settings
});

