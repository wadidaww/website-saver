'use strict';

const http = require('node:http');

const page = (title, body, head = '') =>
  `<!doctype html><html lang="en"><head><title>${title}</title>${head}</head><body>${body}</body></html>`;

const NAV = '<nav><a href="/">Home</a> <a href="/docs/guide">Guide</a> <a href="/app">App</a></nav>';
const FILLER = 'Keeping pages lets an assistant read them later without visiting the site again. '.repeat(12);

const ROUTES = {
  '/': page(
    'Fixture Home',
    `${NAV}<main><h1>Fixture Home</h1><p>Welcome to the fixture site.</p>
     <a href="/docs/guide#intro">Guide again</a> <a href="/private/secret">Secret</a>
     <a href="/files/report.pdf">Report</a> <a href="https://example.com/away">Elsewhere</a>
     <a href="/old">Old page</a> <a href="/missing">Missing</a></main>`
  ),
  '/docs/guide': page(
    'Keeping Guide',
    `${NAV}<article><h1>Keeping Guide</h1>
     <p>${FILLER}</p><p>${FILLER}</p>
     <h2>Steps</h2><ul><li>Open the page</li><li>Press <strong>Keep</strong></li></ul>
     <table><thead><tr><th>Tool</th><th>Use</th></tr></thead><tbody><tr><td>CLI</td><td>Whole sites</td></tr></tbody></table>
     <pre class="shiki language-js"><code><span class="line">const <span><button class="hover">kept</button></span> = true;</span></code></pre>
     <p>${FILLER}</p><p>See the <a href="/docs/deep">deep page</a>.</p>
     <p style="display:none">INVISIBLE TEXT</p></article>
     <script>window.tracked = 'SCRIPT BODY';</script>`,
    '<meta name="description" content="How to keep pages."><meta name="author" content="Fixture Author">'
  ),
  '/docs/deep': page('Deep Page', `${NAV}<main><h1>Deep Page</h1><p>Two links from home.</p><a href="/docs/deeper">Deeper</a></main>`),
  '/docs/deeper': page('Deeper Page', `${NAV}<main><h1>Deeper Page</h1><p>Three links from home.</p></main>`),
  '/app': page(
    'Fixture App',
    `${NAV}<main><h1>Sign in</h1>
     <form id="login" action="/session" method="post" onsubmit="return false">
       <input type="hidden" name="csrf" value="CSRF-TOKEN-VALUE">
       <label for="email">Email address</label><input id="email" name="email" type="email" required>
       <label>Password <input name="password" type="password" value="hunter2"></label>
       <select name="plan"><option>Free</option><option>Pro</option></select>
       <button type="submit" data-testid="sign-in">Sign in</button>
     </form>
     <div><button type="button">Cancel</button><button type="button">Help</button></div></main>`
  ),
  '/strict': page('Strict Page', '<main><h1>Strict Page</h1><p>Served with a strict Content Security Policy.</p></main>'),
  '/hostile': page(
    'Hostile Page',
    `<main><h1>Hostile Page</h1><p>This page tries to leave active content in its saved copy.</p>
     <a id="js-link" href="javascript:alert(1)">Click</a>
     <iframe srcdoc="<script>alert(2)</script>"></iframe><iframe name="defaultView"></iframe>
     <object data="javascript:alert(3)"></object>
     <form action="javascript:alert(4)"><input type="text" name="apikey" value="sk-SECRET-VALUE"></form>
     <img src="/pixel.png" onerror="alert(5)"></main>
     <script>
       Object.defineProperty(window, 'WebsiteKeeper', { get() { return undefined; }, set() {}, configurable: false });
     </script>`,
    '<meta name="csrf-token" content="CSRF-META-VALUE"><meta http-equiv="refresh" content="9999;url=https://evil.test/">'
  ),
  '/shop': page(
    'Fixture Shop',
    `${NAV}<main><h1>Shop</h1>
     <div role="search"><input type="search" name="q" placeholder="Search products"><button type="button" aria-label="Search">🔍</button></div>
     <div role="tablist"><div role="tab" aria-selected="true">All</div><div role="tab" aria-selected="false">Sale</div></div>
     <button type="button" aria-haspopup="menu" aria-expanded="false" id="sort">Sort by</button>
     <h2>Results</h2>
     <ul id="results">${['Lamp', 'Desk', 'Chair', 'Shelf']
       .map(
         (name, index) => `<li class="card"><a class="title" href="/shop/${name.toLowerCase()}">${name}</a>
           <span class="price">${(index + 1) * 10}.00</span><img src="/img/${name.toLowerCase()}.png" alt="${name}">
           <button type="button" class="add">Add to cart</button></li>`
       )
       .join('')}</ul>
     <a href="/shop?page=2" rel="next">Next page</a>
     <a href="/docs/deep" target="_blank" id="new-tab">Open deep page in a new tab</a>
     <h2>Shipping rates</h2>
     <table id="rates"><caption>Rates by region</caption><thead><tr><th>Region</th><th>Days</th><th>Cost</th></tr></thead>
       <tbody><tr><td>Local</td><td>2</td><td>$5</td></tr><tr><td>Abroad</td><td>9</td><td>$25</td></tr></tbody></table>
     <table id="sizes"><tbody><tr><th>Small</th><td>10 cm<script>var csrf = "SCRIPT TOKEN";</script><span hidden>HIDDEN NOTE</span></td></tr><tr><th>Large</th><td>30 cm</td></tr></tbody></table>
     <div id="note" contenteditable="true" aria-label="Order note">TYPED DRAFT TEXT</div>
     <ul id="mixed"><li class="row promo"><b>Ad</b> <i>x</i></li><li class="row"><b>A</b> <i>1</i></li><li class="row"><b>B</b> <i>2</i></li>
       <li class="row"><b>C</b> <i>3</i><textarea>TYPED DRAFT TEXT</textarea></li></ul>
     <form id="clobber"><input name="children"><input name="closest"><input name="a"></form>
     <details><summary>Return policy</summary><p>Thirty days.</p></details></main>
     <script>
       document.getElementById('sort').addEventListener('click', (event) => {
         event.target.setAttribute('aria-expanded', 'true');
         const menu = document.createElement('ul');
         menu.id = 'sort-menu';
         menu.setAttribute('role', 'menu');
         menu.innerHTML = '<li role="menuitem">Price: low to high</li><li role="menuitem">Newest</li>';
         event.target.after(menu);
       });
     </script>`
  ),
  '/tall': page('Tall Page', '<main><h1>Tall Page</h1><div style="height:3000px;background:linear-gradient(#fff,#08c)"></div><p id="end">The end.</p></main>'),
  // A fixed red header, a sticky green bar and a blue page that loads a yellow block when scrolled to.
  '/scroll-page': page(
    'Scroll Page',
    `<header style="position:fixed;top:0;left:0;right:0;height:40px;background:#f00;z-index:2"></header>
     <main style="margin:0;padding-top:40px"><h1>Scroll Page</h1>
     <div style="position:sticky;top:40px;height:30px;background:#0f0"></div>
     <div style="height:3000px;background:#00f"></div><div id="lazy" style="height:200px"></div><p>The end.</p></main>
     <script>
       new IntersectionObserver((entries) => {
         if (entries[0].isIntersecting) document.getElementById('lazy').style.background = '#ff0';
       }).observe(document.getElementById('lazy'));
     </script>`,
    '<style>body{margin:0}</style>'
  ),
  '/private/secret': page('Secret', '<main><h1>Secret</h1><p>Robots must not see this.</p></main>'),
  '/search': page('Search', `${NAV}<main><h1>Search</h1><form action="/results" method="get"><label>Find <input name="q"></label> <button>Go</button></form></main>`),
  '/results': page(
    'Results',
    `<main id="top"><h1>Results</h1><p>Nothing found.</p><a href="#top">Back to top</a>
     <button type="button" id="more">Show more</button>
     <div id="editor" contenteditable="true" aria-label="Notes"></div></main>
     <script>
       document.getElementById('more').addEventListener('click', () => {
         const extra = document.createElement('section');
         extra.id = 'extra';
         extra.textContent = 'More results';
         document.querySelector('main').append(extra);
       });
     </script>`
  ),
  // An app that draws nothing until a slow answer arrives, long after the load event.
  '/slow-app': page(
    'Slow App',
    `<div id="root"><div class="spinner" style="width:40px;height:40px;background:#888"></div></div>
     <script>
       setTimeout(async () => {
         const answer = await (await fetch('/api/slow')).json();
         const main = document.createElement('main');
         main.innerHTML = '<h1>Slow App</h1><p>' + answer.text + '</p>';
         document.getElementById('root').replaceChildren(main);
       }, 400);
     </script>`
  ),
  // Content and an image that load only when scrolled to.
  '/lazy': page(
    'Lazy Page',
    `<main><h1>Lazy Page</h1><p>${FILLER}</p><div style="height:4000px"></div>
     <section id="late"></section><img id="pic" loading="lazy" src="/img/slow.png" width="50" height="50" alt="Late picture"></main>
     <script>
       new IntersectionObserver(async (entries, observer) => {
         if (!entries[0].isIntersecting) return;
         observer.disconnect();
         const answer = await (await fetch('/api/slow')).json();
         document.getElementById('late').textContent = 'LAZY SECTION: ' + answer.text;
       }).observe(document.getElementById('late'));
     </script>`
  ),
  // A page that never stops asking its server and never stops changing.
  '/restless': page(
    'Restless Page',
    `<main><h1>Restless Page</h1><p>${FILLER}</p><ul id="feed"></ul></main>
     <script>
       setInterval(async () => {
         await fetch('/api/ping');
         const line = document.createElement('li');
         line.textContent = 'update ' + Date.now() + ' ' + 'x'.repeat(400);
         document.getElementById('feed').append(line);
       }, 150);
     </script>`
  ),
  // A carousel: it changes for ever, but only in place.
  '/carousel': page(
    'Carousel Page',
    `<main><h1>Carousel Page</h1><p>${FILLER}</p><div id="slide">Slide 0</div></main>
     <script>
       let slide = 0;
       setInterval(() => {
         const next = document.createElement('span');
         next.textContent = 'Slide ' + (++slide % 3);
         document.getElementById('slide').replaceChildren(next);
       }, 200);
     </script>`
  ),
  // A page that blocks itself with an alert box.
  '/alert': page('Alert Page', '<main><h1>Alert Page</h1></main><script>setTimeout(() => alert("Stop"), 300);</script>'),
  // A page that reports to its server for ever, as analytics do.
  '/beacon': page(
    'Beacon Page',
    `<main><h1>Beacon Page</h1><p>${FILLER}</p></main>
     <script>setInterval(() => navigator.sendBeacon('/api/ping', 'alive'), 200);</script>`
  ),
  '/flaky': page('Flaky Page', '<main><h1>Flaky Page</h1><p>Answers on the second try.</p></main>'),
  // A page that fires trusted-looking events and changes itself with nobody at the keyboard.
  '/forge': page(
    'Forge',
    `<main><h1>Forge</h1><form id="auto" onsubmit="event.preventDefault()"><input type="checkbox" id="agree" name="agree"></form></main>
     <script>
       let ticks = 0;
       const timer = setInterval(() => {
         document.getElementById('auto').requestSubmit();
         document.getElementById('agree').click();
         const line = document.createElement('p');
         line.textContent = 'tick ' + ticks;
         document.body.append(line);
         if (++ticks > 15) clearInterval(timer);
       }, 100);
     </script>`
  )
};

// A 1x1 transparent PNG.
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const SLOW_MS = 1200;
const visits = {};

function handle(request, response) {
  const { pathname } = new URL(request.url, 'http://fixture');
  visits[pathname] = (visits[pathname] || 0) + 1;
  if (pathname === '/api/slow') {
    setTimeout(() => response.writeHead(200, { 'content-type': 'application/json' }).end('{"text":"SLOW ANSWER ARRIVED"}'), SLOW_MS);
  } else if (pathname === '/api/ping') {
    response.writeHead(200, { 'content-type': 'application/json' }).end('{}');
  } else if (pathname === '/img/slow.png') {
    setTimeout(() => response.writeHead(200, { 'content-type': 'image/png' }).end(PIXEL), SLOW_MS);
  } else if (pathname === '/flaky' && visits[pathname] === 1) {
    response.writeHead(503, { 'content-type': 'text/html' }).end(page('Busy', '<h1>Try again</h1>'));
  } else if (pathname === '/away' || pathname === '/far-away') {
    // The same server under another name: to the browser, a different site.
    const host = pathname === '/away' ? 'localhost' : '127.0.0.2';
    response.writeHead(302, { location: `http://${host}:${request.socket.localPort}/docs/guide` }).end();
  } else if (pathname === '/robots.txt') {
    response.writeHead(200, { 'content-type': 'text/plain' }).end('User-agent: *\nDisallow: /private/\n');
  } else if (pathname === '/old') {
    response.writeHead(302, { location: '/docs/guide' }).end();
  } else if (pathname === '/files/report.pdf') {
    response.writeHead(200, { 'content-type': 'application/pdf' }).end('%PDF-1.4');
  } else if (ROUTES[pathname]) {
    const headers = { 'content-type': 'text/html; charset=utf-8' };
    if (pathname === '/strict') {
      headers['content-security-policy'] = "default-src 'self'; script-src 'self'; require-trusted-types-for 'script'";
    }
    response.writeHead(200, headers).end(ROUTES[pathname]);
  } else {
    response.writeHead(404, { 'content-type': 'text/html' }).end(page('Not found', '<h1>Not found</h1>'));
  }
}

/**
 * Start the fixture site on a random local port. Resolves to { url, close }.
 * With `twin`, the site also answers at 127.0.0.2 on the same port (`twinUrl`), as a second site.
 */
function startServer({ twin = false } = {}) {
  return new Promise((resolve) => {
    const server = http.createServer(handle);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      const second = twin ? http.createServer(handle) : null;
      const ready = () =>
        resolve({
          url: `http://127.0.0.1:${port}`,
          twinUrl: twin ? `http://127.0.0.2:${port}` : null,
          close: async () => {
            if (second) await new Promise((done) => second.close(done));
            await new Promise((done) => server.close(done));
          }
        });
      if (second) second.listen(port, '127.0.0.2', ready);
      else ready();
    });
  });
}

module.exports = { startServer };
