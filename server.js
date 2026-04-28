const express = require('express');
const path = require('path');
const fs = require('fs');
const os = require('os');
const puppeteer = require('puppeteer-extra');
const StealthPlugin = require('puppeteer-extra-plugin-stealth');

puppeteer.use(StealthPlugin());

const app = express();
const PORT = 3000;

function getChromePath() {
  const platform = os.platform();
  if (platform === 'darwin') {
    return '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  } else if (platform === 'linux') {
    const paths = ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
    for (const p of paths) { if (fs.existsSync(p)) return p; }
  } else if (platform === 'win32') {
    const paths = [
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'
    ];
    for (const p of paths) { if (fs.existsSync(p)) return p; }
  }
  return null;
}

// Debug directory for screenshots
const DEBUG_DIR = path.join(__dirname, 'debug');
if (!fs.existsSync(DEBUG_DIR)) fs.mkdirSync(DEBUG_DIR);

// ── Selector Configuration ──────────────────────────────────────────────
const SELECTORS = {
  // Search results page — multiple fallbacks
  resultItem: [
    'div[data-asin][data-component-type="s-search-result"]',
    'div.s-result-item[data-asin]',
    'div[data-asin]',
  ],
  resultLink: [
    'h2 a.a-link-normal',
    'h2 a',
    'a.a-link-normal.s-underline-text',
    'a.a-link-normal[href*="/dp/"]',
  ],

  // Product detail page
  productTitle: ['#productTitle', '#title span', '#title_feature_div #title'],
  price: [
    '.a-price .a-offscreen',
    '#corePrice_feature_div .a-offscreen',
    '.apexPriceToPay .a-offscreen',
    '#priceblock_ourprice',
    '#priceblock_dealprice',
    '#price_inside_buybox',
    '.a-price-whole',
    '#newBuyBoxPrice',
  ],
  category: [
    '#wayfinding-breadcrumbs_feature_div',
    '#nav-subnav .nav-a-content',
    'ul.a-unordered-list.a-horizontal.a-size-small',
  ],
  bullets: [
    '#feature-bullets ul li span.a-list-item',
    '#feature-bullets li span',
    '#featurebullets_feature_div li span',
  ],
  description: [
    '#productDescription p',
    '#productDescription',
    '#productDescription_feature_div p',
    '#aplus_feature_div',
  ],
};

// ── Utility ─────────────────────────────────────────────────────────────
function randomDelay(min = 2000, max = 5000) {
  return new Promise((resolve) =>
    setTimeout(resolve, Math.floor(Math.random() * (max - min + 1)) + min)
  );
}

function trySelectors(selectorList) {
  // Returns a page.evaluate-friendly function body
  return selectorList;
}

// ── Serve Frontend ──────────────────────────────────────────────────────
app.use(express.static(path.join(__dirname, 'public')));

// Serve debug screenshots
app.use('/debug', express.static(DEBUG_DIR));

// ── SSE Scrape Endpoint ─────────────────────────────────────────────────
app.get('/api/scrape', async (req, res) => {
  const query = req.query.query;
  const maxResults = Math.min(parseInt(req.query.limit) || 25, 50);

  if (!query) {
    return res.status(400).json({ error: 'Missing query parameter' });
  }

  // Set up SSE headers
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();

  const sendEvent = (event, data) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  let browser;

  try {
    sendEvent('status', { message: 'Launching browser...' });

    const chromePath = getChromePath();
    if (!chromePath) {
      throw new Error('Chrome not found. Please install Google Chrome.');
    }

    browser = await puppeteer.launch({
      headless: true,
      executablePath: chromePath,
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-blink-features=AutomationControlled',
        '--disable-web-security',
        '--disable-features=IsolateOrigins,site-per-process',
        '--window-size=1366,768',
        '--disable-dev-shm-usage',
        '--disable-gpu',
        '--disable-software-rasterizer',
        '--disable-accelerated-2d-canvas',
        '--disable-extensions',
        '--disable-background-networking',
        '--disable-default-apps',
        '--disable-sync',
        '--disable-translate',
        '--metrics-recording-only',
        '--mute-audio',
        '--no-first-run',
        '--safebrowsing-disable-auto-update',
        '--ignore-certificate-errors',
        '--ignore-ssl-errors',
        '--ignore-certificate-errors-spki-list',
      ],
      defaultViewport: { width: 1366, height: 768 },
      handleSIGINT: true,
      handleSIGTERM: true,
      dumpio: false,
    });

    const page = await browser.newPage();

    // Set realistic headers
    await page.setUserAgent(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36'
    );

    await page.setExtraHTTPHeaders({
      'Accept-Language': 'en-IN,en-GB;q=0.9,en-US;q=0.8,en;q=0.7',
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
      'sec-ch-ua': '"Google Chrome";v="125", "Chromium";v="125", "Not.A/Brand";v="24"',
      'sec-ch-ua-mobile': '?0',
      'sec-ch-ua-platform': '"macOS"',
    });

    // Block heavy resources to speed things up, but allow CSS for rendering
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      const type = req.resourceType();
      if (['image', 'media', 'font', 'other'].includes(type)) {
        req.abort();
      } else {
        req.continue();
      }
    });

    // ── Step 1: Search Results ─────────────────────────────────────────
    const searchUrl = `https://www.amazon.in/s?k=${encodeURIComponent(query)}`;
    sendEvent('status', { message: `Searching Amazon for "${query}"...` });

    await page.goto(searchUrl, { waitUntil: 'networkidle2', timeout: 45000 });
    await randomDelay(2000, 4000);

    // Save debug screenshot
    const debugFile = `search_${Date.now()}.png`;
    await page.screenshot({ path: path.join(DEBUG_DIR, debugFile), fullPage: false });
    console.log(`[DEBUG] Search page screenshot saved: debug/${debugFile}`);

    // Check for CAPTCHA
    const captchaPresent = await page.$('form[action="/errors/validateCaptcha"]');
    if (captchaPresent) {
      sendEvent('error', {
        message: 'Amazon CAPTCHA detected. Please try again in a few minutes, or use a VPN/different network.',
      });
      return res.end();
    }

    // Try to find result items with fallback selectors
    let resultSelector = null;
    for (const sel of SELECTORS.resultItem) {
      const found = await page.$$(sel);
      if (found.length > 0) {
        resultSelector = sel;
        sendEvent('status', { message: `Found ${found.length} result items on page.` });
        break;
      }
    }

    if (!resultSelector) {
      // Dump the page title & URL for debugging
      const pageTitle = await page.title();
      const pageUrl = page.url();
      console.log(`[DEBUG] Page title: "${pageTitle}", URL: ${pageUrl}`);

      // Try waiting a bit longer
      sendEvent('status', { message: 'Page loading slowly, waiting for results...' });
      await randomDelay(3000, 5000);

      for (const sel of SELECTORS.resultItem) {
        const found = await page.$$(sel);
        if (found.length > 0) {
          resultSelector = sel;
          break;
        }
      }
    }

    if (!resultSelector) {
      const pageTitle = await page.title();
      sendEvent('error', {
        message: `Could not find product results on the page (page title: "${pageTitle}"). Amazon may be blocking the request. Try again in a minute.`,
      });
      return res.end();
    }

    // Scroll down to trigger lazy-loaded results
    await page.evaluate(async () => {
      for (let i = 0; i < 8; i++) {
        window.scrollBy(0, window.innerHeight);
        await new Promise((r) => setTimeout(r, 600));
      }
      // Scroll back to top
      window.scrollTo(0, 0);
    });
    await randomDelay(1000, 2000);

    // Extract product links using fallback selectors
    const productLinks = await page.evaluate(
      (resultSel, linkSelectors, limit) => {
        const items = document.querySelectorAll(resultSel);
        const links = [];
        const seenAsins = new Set();

        for (const item of items) {
          if (links.length >= limit) break;

          const asin = item.getAttribute('data-asin');
          if (!asin || asin.trim() === '' || seenAsins.has(asin)) continue;

          // Try multiple link selectors
          let href = null;
          for (const linkSel of linkSelectors) {
            const linkEl = item.querySelector(linkSel);
            if (linkEl && linkEl.getAttribute('href')) {
              href = linkEl.getAttribute('href');
              break;
            }
          }

          if (!href) continue;

          // Skip sponsored/ad results that link away from amazon
          if (!href.includes('/dp/') && !href.includes('/gp/')) continue;

          const fullUrl = href.startsWith('http')
            ? href
            : `https://www.amazon.in${href}`;

          // Clean URL — remove tracking params after ref= for shorter URLs
          const cleanUrl = fullUrl.split('&ref')[0].split('&qid')[0];

          seenAsins.add(asin);
          links.push({ asin, url: cleanUrl });
        }

        return links;
      },
      resultSelector,
      SELECTORS.resultLink,
      maxResults
    );

    sendEvent('status', {
      message: `Found ${productLinks.length} products. Starting deep scrape...`,
      total: productLinks.length,
    });

    if (productLinks.length === 0) {
      sendEvent('error', { message: 'No product links extracted. The result items exist but no valid product links were found inside them.' });
      return res.end();
    }

    // ── Step 2: Deep Scrape Each Product ───────────────────────────────
    const results = [];
    let productPage = null;

    for (let i = 0; i < productLinks.length; i++) {
      const { asin, url } = productLinks[i];

      sendEvent('progress', {
        current: i + 1,
        total: productLinks.length,
        message: `Scraping product ${i + 1} of ${productLinks.length}...`,
      });

      try {
        // Create fresh page for each product to avoid frame detachment
        if (productPage) {
          try { await productPage.close(); } catch (e) {}
        }
        productPage = await browser.newPage();
        
        // Set fresh headers for each page
        await productPage.setUserAgent(
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36'
        );

        await productPage.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
        await randomDelay(2000, 4000);

        // Check for CAPTCHA on product page
        const captcha = await productPage.$('form[action="/errors/validateCaptcha"]');
        if (captcha) {
          sendEvent('warning', {
            message: `CAPTCHA hit on product ${i + 1}. Waiting before retry...`,
          });
          await randomDelay(10000, 15000);
          await productPage.goto(url, { waitUntil: 'domcontentloaded', timeout: 25000 });
          await randomDelay(2000, 4000);

          // Check again
          const captcha2 = await productPage.$('form[action="/errors/validateCaptcha"]');
          if (captcha2) {
            sendEvent('warning', { message: `Still CAPTCHA blocked on product ${i + 1}. Skipping.` });
            results.push({
              index: i + 1, asin, name: 'CAPTCHA BLOCKED', price: 'N/A',
              category: 'N/A', description: 'Amazon CAPTCHA prevented scraping', url,
            });
            continue;
          }
        }

        const productData = await productPage.evaluate((selectors) => {
          const getTextFirst = (selectorList) => {
            const list = Array.isArray(selectorList) ? selectorList : [selectorList];
            for (const sel of list) {
              const el = document.querySelector(sel);
              if (el) {
                const text = el.textContent.trim();
                if (text) return text;
              }
            }
            return '';
          };

          // Product title
          const name = getTextFirst(selectors.productTitle) || 'N/A';

          // Price — try multiple selectors
          const price = getTextFirst(selectors.price) || 'N/A';

          // Category — from breadcrumbs
          let category = 'N/A';
          for (const catSel of selectors.category) {
            const breadcrumbEl = document.querySelector(catSel);
            if (breadcrumbEl) {
              const crumbs = breadcrumbEl.querySelectorAll('a');
              if (crumbs.length > 0) {
                const parts = [];
                crumbs.forEach((a) => {
                  const text = a.textContent.trim();
                  if (text) parts.push(text);
                });
                if (parts.length > 0) {
                  category = parts.join(' > ');
                  break;
                }
              }
            }
          }

          // Description — bullets first, then description block
          let description = 'N/A';
          for (const bulletSel of selectors.bullets) {
            const bulletEls = document.querySelectorAll(bulletSel);
            const bullets = [];
            bulletEls.forEach((el) => {
              const text = el.textContent.trim();
              // Filter out breadcrumb-like text and very short entries
              if (text && text.length > 5 && !text.includes('›')) {
                bullets.push(text);
              }
            });
            if (bullets.length > 0) {
              description = bullets.join(' | ');
              break;
            }
          }

          // Fallback to description block if no bullets
          if (description === 'N/A') {
            for (const descSel of selectors.description) {
              const descEl = document.querySelector(descSel);
              if (descEl) {
                const text = descEl.textContent.trim();
                if (text && text.length > 10) {
                  description = text.substring(0, 1000); // Cap at 1000 chars
                  break;
                }
              }
            }
          }

          return { name, price, category, description };
        }, SELECTORS);

        const product = {
          index: i + 1,
          asin,
          ...productData,
          url,
        };

        results.push(product);
        sendEvent('product', product);
      } catch (err) {
        const isConnectionError = 
          err.message.includes('Connection closed') || 
          err.message.includes('Protocol error') ||
          err.message.includes('Target closed') ||
          err.message.includes('detached Frame');
        
        if (isConnectionError) {
          sendEvent('warning', { message: `Connection lost for product ${i + 1}. Attempting recovery...` });
          // Try to continue with next product
        }
        
        sendEvent('warning', {
          message: `Failed to scrape product ${i + 1} (${asin}): ${err.message}`,
        });
        results.push({
          index: i + 1,
          asin,
          name: 'SCRAPE FAILED',
          price: 'N/A',
          category: 'N/A',
          description: `Error: ${err.message}`,
          url,
        });
      } finally {
        if (productPage) {
          try { await productPage.close(); } catch (e) {}
          productPage = null;
        }
      }

      // Random delay between products
      if (i < productLinks.length - 1) {
        await randomDelay(2000, 4500);
      }
    }

    // ── Done ───────────────────────────────────────────────────────────
    sendEvent('complete', {
      message: `Scrape complete. ${results.length} products extracted.`,
      total: results.length,
      results,
    });
  } catch (err) {
    console.error('[SCRAPER ERROR]', err.message);
    if (err.message.includes('Target closed') || err.message.includes('Browser closed')) {
      sendEvent('error', { message: 'Browser crashed. Please try again.' });
    } else {
      sendEvent('error', { message: `Scraper error: ${err.message}` });
    }
  } finally {
    if (browser) {
      try { await browser.close(); } catch (e) {}
    }
    try { res.end(); } catch (e) {}
  }
});

// ── Start Server ────────────────────────────────────────────────────────
app.listen(PORT, () => {
  console.log(`\n  🔍 Amazon Scraper running at http://localhost:${PORT}\n`);
});
