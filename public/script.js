const search = document.getElementById('search');
const scrape = document.getElementById('scrape');
const statusWrap = document.getElementById('status-wrap');
const statusDot = document.getElementById('status-dot');
const statusLabel = document.getElementById('status-label');

const stats = document.getElementById('stats');
const found = document.getElementById('found');
const scraped = document.getElementById('scraped');
const success = document.getElementById('success');
const time = document.getElementById('time');

const progress = document.getElementById('progress');
const progressText = document.getElementById('progress-text');
const progressCount = document.getElementById('progress-count');
const progressFill = document.getElementById('progress-fill');
const log = document.getElementById('log');
const cancel = document.getElementById('cancel');

const results = document.getElementById('results');
const count = document.getElementById('count');
const tbody = document.getElementById('tbody');
const exportCsv = document.getElementById('export-csv');
const exportJson = document.getElementById('export-json');

const errorEl = document.getElementById('error');
const errorMsg = document.getElementById('error-msg');

let es = null, products = [], start = null, timer = null, totalFound = 0, successCount = 0;

document.querySelectorAll('.tag').forEach(t => t.onclick = () => { search.value = t.dataset.q; startScrape(t.dataset.q); });
scrape.onclick = () => { const q = search.value.trim(); if (q) startScrape(q); };
search.onkeydown = e => { if (e.key === 'Enter') { const q = search.value.trim(); if (q) startScrape(q); } };
cancel.onclick = () => { if (es) es.close(); setStatus('done', 'cancelled'); clearInterval(timer); unlock(); };
exportCsv.onclick = () => exportCSV(products);
exportJson.onclick = () => exportJSON(products);

document.addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && e.key === 's') {
    e.preventDefault();
    if (products.length) exportCSV(products);
  }
  if ((e.ctrlKey || e.metaKey) && e.key === 'j') {
    e.preventDefault();
    if (products.length) exportJSON(products);
  }
});

function startScrape(query) {
  reset();
  lock();
  setStatus('active', 'scraping');
  stats.classList.remove('hidden');
  progress.classList.remove('hidden');
  progressText.textContent = 'connecting...';
  start = Date.now();
  timer = setInterval(updateTimer, 1000);
  es = new EventSource('/api/scrape?query=' + encodeURIComponent(query));
  
  es.addEventListener('status', e => {
    const d = JSON.parse(e.data);
    progressText.textContent = d.message;
    addLog(d.message);
    if (d.total) { totalFound = d.total; found.textContent = totalFound; }
  });
  
  es.addEventListener('progress', e => {
    const d = JSON.parse(e.data);
    const pct = Math.round((d.current / d.total) * 100);
    progressFill.style.width = pct + '%';
    progressCount.textContent = d.current + ' / ' + d.total;
    progressText.textContent = d.message;
    scraped.textContent = d.current;
    if (!totalFound) { totalFound = d.total; found.textContent = totalFound; }
  });
  
  es.addEventListener('product', e => {
    const p = JSON.parse(e.data);
    products.push(p);
    if (p.name !== 'SCRAPE FAILED' && p.name !== 'CAPTCHA BLOCKED') { successCount++; success.textContent = successCount; }
    if (products.length === 1) { results.classList.remove('hidden'); }
    count.textContent = products.length + ' products';
    addRow(p);
  });
  
  es.addEventListener('warning', e => { const d = JSON.parse(e.data); addLog(d.message, 'warn'); });
  
  es.addEventListener('error', e => {
    try { const d = JSON.parse(e.data); showError(d.message); } catch { showError('connection lost.'); }
    es.close(); es = null; setStatus('done', 'error'); clearInterval(timer); unlock();
  });
  
  es.addEventListener('complete', e => {
    const d = JSON.parse(e.data);
    progressText.textContent = d.message;
    progressFill.style.width = '100%';
    progressCount.textContent = d.total + ' / ' + d.total;
    addLog(d.message);
    scraped.textContent = d.total;
    es.close(); es = null; setStatus('done', 'complete'); clearInterval(timer); unlock();
    setTimeout(() => {
      const validProducts = products.filter(p => p.name !== 'SCRAPE FAILED' && p.name !== 'CAPTCHA BLOCKED');
      if (validProducts.length) {
        progressText.textContent = 'Downloading CSV...';
        exportCSV(products);
      }
    }, 800);
  });
}

function lock() { scrape.disabled = true; search.disabled = true; }
function unlock() { scrape.disabled = false; search.disabled = false; }

function setStatus(s, t) { statusWrap.className = 'status ' + s; statusLabel.textContent = t; }

function reset() {
  products = []; successCount = 0; totalFound = 0;
  tbody.innerHTML = ''; log.innerHTML = ''; progressFill.style.width = '0%'; progressCount.textContent = '';
  results.classList.add('hidden'); errorEl.classList.add('hidden'); stats.classList.add('hidden');
  found.textContent = '0'; scraped.textContent = '0'; success.textContent = '0'; time.textContent = '0:00';
  clearInterval(timer);
}

function updateTimer() {
  if (!start) return;
  const diff = Math.floor((Date.now() - start) / 1000);
  const m = Math.floor(diff / 60);
  const s = diff % 60;
  time.textContent = m + ':' + s.toString().padStart(2, '0');
}

function addLog(msg, type = '') {
  const d = document.createElement('div');
  d.textContent = msg;
  if (type === 'warn') d.style.color = '#fbbf24';
  log.appendChild(d);
  log.scrollTop = log.scrollHeight;
}

function showError(msg) { errorEl.classList.remove('hidden'); errorMsg.textContent = msg; }

function addRow(p) {
  const tr = document.createElement('tr');
  if (p.name === 'SCRAPE FAILED' || p.name === 'CAPTCHA BLOCKED') tr.style.opacity = '0.4';
  const desc = p.description || 'n/a';
  const long = desc.length > 100;
  tr.innerHTML = '<td class="col-num">' + p.index + '</td>' +
    '<td class="col-name"><div class="name"><a href="' + (p.url || '') + '" target="_blank">' + esc(trunc(p.name, 60)) + '</a></div></td>' +
    '<td class="col-cat"><span class="cat">' + esc(p.category) + '</span></td>' +
    '<td class="col-price"><span class="price">' + esc(p.price) + '</span></td>' +
    '<td class="col-desc"><span class="desc' + (long ? ' truncate' : '') + '">' + esc(desc) + '</span></td>';
  if (long) tr.querySelector('.truncate').onclick = function() { this.classList.toggle('truncate'); };
  tbody.appendChild(tr);
}

function trunc(s, n) { if (!s || s.length <= n) return s; return s.substring(0, n) + '…'; }
function esc(s) { if (!s) return ''; const d = document.createElement('div'); d.textContent = s; return d.innerHTML; }

function exportCSV(data) {
  if (!data.length) return;
  const headers = ['#', 'Product Name', 'Category', 'Price', 'Description', 'URL'];
  const rows = data.map(p => [p.index, clean(p.name), clean(p.category), clean(p.price), clean(p.description), String(p.url || '')]);
  let csv = headers.map(h => '"' + h + '"').join(',') + '\n';
  rows.forEach(row => { csv += row.map(cell => '"' + String(cell || '').replace(/"/g, '""') + '"').join(',') + '\n'; });
  const bom = '\ufeff';
  download(bom + csv, 'amazon_scrape_' + date() + '.csv', 'text/csv;charset=utf-8');
}

function clean(str) { if (!str) return ''; return str.replace(/\s+/g, ' ').trim(); }

function exportJSON(data) {
  if (!data.length) return;
  download(JSON.stringify(data.map(p => ({index: p.index, name: p.name, category: p.category, price: p.price, description: p.description, url: p.url})), null, 2), 'amazon_scrape_' + date() + '.json', 'application/json');
}

function download(content, name, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([content], {type}));
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}

function date() { return new Date().toISOString().slice(0, 10); }