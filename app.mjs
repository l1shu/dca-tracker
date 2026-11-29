import { calculate, empty, uid, validate, summarizePortfolio, tradeAmounts, compareCostMethods } from './ledger.mjs?v=average-lifo';

const $ = id => document.getElementById(id);
const config = window.DCA_CONFIG || {};
const cloud = Boolean(config.supabaseUrl && config.supabasePublishableKey);
const storageKey = 'dca-ledger-v1';
let db, owner, revision = 0, selected, book = empty(), editor, busy = false, authRun = 0;
const number = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 11 });
const money = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const price = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 8 });
const percent = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 2, signDisplay: 'exceptZero' });
const format = (value, formatter = money) => value === null ? '—' : formatter.format(value);
const tone = value => value > 0 ? 'positive' : value < 0 ? 'negative' : '';
const active = () => book.assets.find(asset => asset.id === selected);

const iconPaths = {
  'book-open': ['M12 7v14', 'M3 18V5a1 1 0 0 1 1-1h3a5 5 0 0 1 5 5 5 5 0 0 1 5-5h3a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-4a4 4 0 0 0-4 2 4 4 0 0 0-4-2H4a1 1 0 0 1-1-1Z'],
  'panel-left-close': ['M9 3v18', 'M16 15l-3-3 3-3'],
  'panel-left-open': ['M9 3v18', 'M14 9l3 3-3 3'],
  'layout-dashboard': ['M3 3h7v9H3z', 'M14 3h7v5h-7z', 'M14 12h7v9h-7z', 'M3 16h7v5H3z'],
  'refresh-cw': ['M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8', 'M21 3v5h-5', 'M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16', 'M3 21v-5h5'],
  'chevron-down': ['m6 9 6 6 6-6'],
  plus: ['M5 12h14', 'M12 5v14'],
  x: ['m18 6-12 12', 'm6 6 12 12'],
  upload: ['M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4', 'm17 8-5-5-5 5', 'M12 3v12'],
  download: ['M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4', 'm7 10 5 5 5-5', 'M12 15V3']
};
function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  for (const [key, value] of Object.entries({
    class: 'icon', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
    'stroke-width': '1.75', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true'
  })) svg.setAttribute(key, value);
  if (name.startsWith('panel-left')) {
    const rect = document.createElementNS(ns, 'rect');
    for (const [key, value] of Object.entries({ x: 3, y: 3, width: 18, height: 18, rx: 2 })) rect.setAttribute(key, value);
    svg.append(rect);
  }
  for (const path of iconPaths[name]) {
    const node = document.createElementNS(ns, 'path');
    node.setAttribute('d', path);
    svg.append(node);
  }
  return svg;
}
const narrow = matchMedia('(max-width: 640px)');
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const sidebarKey = 'dca-sidebar-v1';
let desktopSidebar;
let mobileSidebar = 'collapsed';
let lastAsset, toastTimer, hideTimer;
try { desktopSidebar = localStorage.getItem(sidebarKey) === 'collapsed' ? 'collapsed' : 'expanded'; }
catch { desktopSidebar = 'expanded'; }
function updateSidebar() {
  const collapsed = (narrow.matches ? mobileSidebar : desktopSidebar) === 'collapsed';
  document.body.dataset.sidebar = collapsed ? 'collapsed' : 'expanded';
  const toggle = $('toggle-sidebar');
  const label = collapsed ? '展开侧栏' : '折叠侧栏';
  toggle.setAttribute('aria-expanded', !collapsed);
  toggle.setAttribute('aria-label', label);
  toggle.title = label;
  toggle.replaceChildren(icon(collapsed ? 'panel-left-open' : 'panel-left-close'));
}
document.querySelectorAll('[data-icon]').forEach(node => node.prepend(icon(node.dataset.icon)));
for (const [id, name] of [['import','upload'], ['export','download'], ['add-trade','plus']]) $(id).prepend(icon(name));
$('toggle-sidebar').onclick = () => {
  const next = document.body.dataset.sidebar === 'collapsed' ? 'expanded' : 'collapsed';
  if (narrow.matches) mobileSidebar = next;
  else {
    desktopSidebar = next;
    try { localStorage.setItem(sidebarKey, next); } catch { /* The toggle still works during this visit. */ }
  }
  updateSidebar();
};
narrow.addEventListener('change', updateSidebar);
updateSidebar();

function toast(text) {
  const node = $('toast');
  clearTimeout(toastTimer);
  clearTimeout(hideTimer);
  node.hidden = true;
  node.classList.remove('leaving');
  $('toast-text').textContent = text;
  void node.offsetWidth;
  node.hidden = false;
  toastTimer = setTimeout(() => {
    node.classList.add('leaving');
    hideTimer = setTimeout(() => { node.hidden = true; }, reduced.matches ? 0 : 160);
  }, 2800);
}
const initials = symbol => symbol.slice(0, 2);
const viewed = new Set();
function countIn(node, value, formatter) {
  if (value === null || value === 0 || reduced.matches) return;
  const figure = element('span', formatter.format(0), 'count-figure');
  figure.setAttribute('aria-hidden', 'true');
  node.firstChild.replaceWith(element('span', formatter.format(value), 'sr-only'), figure);
  const start = performance.now();
  function step(time) {
    const progress = Math.max(0, Math.min(1, (time - start) / 500));
    figure.textContent = formatter.format(value * (1 - (1 - progress) ** 3));
    if (progress < 1 && figure.isConnected && !reduced.matches) requestAnimationFrame(step);
    else figure.textContent = formatter.format(value);
  }
  requestAnimationFrame(step);
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}
function button(text, handler, className = 'quiet') {
  const node = element('button', text, className);
  node.type = 'button';
  node.onclick = handler;
  return node;
}
function message(text, target = 'status') {
  $(target).textContent = text;
  $(target).hidden = !text;
}
function navigate(assetId) {
  selected = assetId;
  if (assetId && narrow.matches) { mobileSidebar = 'collapsed'; updateSidebar(); }
  render();
}

function renderAllocation(assets, total, currency) {
  const chart = element('section', undefined, 'allocation');
  const title = element('h3', '持仓成本构成');
  chart.append(title);
  if (total <= 0) {
    chart.append(element('p', '当前没有持仓成本。', 'allocation-note'));
    return chart;
  }

  const colors = ['#4F46E5', '#8179ED', '#3B34B8', '#A9A3F3', '#635BAE', '#C6C1F8'];
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 160 160');
  svg.setAttribute('aria-hidden', 'true');
  const ring = element('div', undefined, 'allocation-ring');
  const center = element('div', undefined, 'allocation-center');
  center.setAttribute('aria-hidden', 'true');
  center.append(element('span', currency), element('strong', format(total)));
  ring.append(svg, center);
  const legend = element('ul', undefined, 'allocation-legend');
  let offset = 0;
  assets.filter(({ totals }) => totals.cost > 0).forEach(({ asset, totals }, index) => {
    const share = totals.cost / total;
    const color = colors[index % colors.length];
    const circle = document.createElementNS(ns, 'circle');
    for (const [key, value] of Object.entries({
      cx: 80, cy: 80, r: 63, pathLength: 1, fill: 'none', stroke: color,
      'stroke-width': 26, 'stroke-dasharray': `${Math.min(1, share)} ${Math.max(0, 1 - share)}`,
      'stroke-dashoffset': -offset, transform: 'rotate(-90 80 80)'
    })) circle.setAttribute(key, value);
    svg.append(circle);
    offset += share;

    const item = element('li');
    const dot = element('span', undefined, 'allocation-dot');
    dot.style.backgroundColor = color;
    dot.setAttribute('aria-hidden', 'true');
    const open = button(asset.symbol, () => navigate(asset.id), 'allocation-link');
    open.prepend(dot);
    item.append(open, element('span', format(totals.cost)), element('span', formatShare(share)));
    legend.append(item);
  });
  const visual = element('div', undefined, 'allocation-visual');
  visual.append(ring, legend);
  chart.append(visual);
  return chart;
}

const formatShare = share => share.toLocaleString('zh-CN', { style: 'percent', maximumFractionDigits: 1 });

let overviewValuations = [];

function renderOverview() {
  overviewValuations = [];
  const fragment = document.createDocumentFragment();
  for (const group of summarizePortfolio(book.assets)) {
    const section = element('section', undefined, 'panel portfolio-group');
    const heading = element('div', undefined, 'history-head');
    heading.append(element('h2', group.currency), element('span', `${group.assets.length} 项资产`));
    const metrics = element('dl', undefined, 'portfolio-metrics');
    for (const [label, value, color] of [
      ['持仓成本', group.cost], ['已实现盈亏', group.realized, tone(group.realized)],
      ['累计买入额', group.buys], ['累计卖出额', group.sells], ['累计手续费', group.fees]
    ]) {
      const pair = element('div');
      pair.append(element('dt', label), element('dd', format(value), color));
      metrics.append(pair);
    }
    const pnlMetric = element('div');
    const pnlValue = element('dd');
    const coverage = element('small', undefined, 'quote-coverage');
    pnlMetric.append(element('dt', '未实现盈亏'), pnlValue, coverage);
    metrics.insertBefore(pnlMetric, metrics.children[2]);
    overviewValuations.push({ assets: group.assets, value: pnlValue, coverage });
    const scroller = element('div', undefined, 'scroller overview-table');
    scroller.tabIndex = 0;
    scroller.setAttribute('role', 'region');
    scroller.setAttribute('aria-label', `${group.currency} 资产明细`);
    const table = element('table');
    const head = table.createTHead().insertRow();
    for (const title of ['资产', '持仓份额', '持仓均价', '持仓成本', '成本占比', '已实现盈亏']) {
      const cell = element('th', title);
      cell.scope = 'col';
      head.append(cell);
    }
    const body = table.createTBody();
    const sortedAssets = [...group.assets].sort((a, b) => b.totals.cost - a.totals.cost);
    for (const { asset, totals } of sortedAssets) {
      const row = body.insertRow();
      const assetCell = row.insertCell();
      const open = button(asset.symbol, () => navigate(asset.id), 'portfolio-asset');
      const tile = element('span', initials(asset.symbol), 'asset-tile');
      tile.setAttribute('aria-hidden', 'true');
      open.prepend(tile);
      assetCell.append(open);
      row.append(element('td', format(totals.holding, number)),
        element('td', format(totals.average, price)), element('td', format(totals.cost)));
      const share = group.cost ? totals.cost / group.cost : null;
      const shareCell = row.insertCell();
      if (share !== null) {
        const bar = element('span', undefined, 'share-bar');
        bar.setAttribute('aria-hidden', 'true');
        const fill = element('span');
        fill.style.width = `${100 * share}%`;
        bar.append(fill);
        shareCell.append(bar);
      }
      shareCell.append(share === null ? '—' : formatShare(share));
      row.append(element('td', format(totals.realized), tone(totals.realized)));
    }
    scroller.append(table);
    section.append(heading, metrics, renderAllocation(sortedAssets, group.cost, group.currency), scroller);
    fragment.append(section);
  }
  $('portfolio').replaceChildren(fragment);
  renderOverviewPnl();
}

$('show-overview').onclick = () => navigate();

function confirmAction(title, text) {
  const dialog = $('confirmation');
  if (dialog.open) return Promise.resolve(false);
  $('confirmation-title').textContent = title;
  $('confirmation-text').textContent = text;
  dialog.returnValue = 'cancel';
  dialog.showModal();
  return new Promise(resolve => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'confirm'), { once: true });
  });
}

const quoteInterval = 30_000;
const quoteTime = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  timeZoneName: 'short'
});
const cryptoSymbols = ['BTC', 'ETH'];
const marketSymbols = [...cryptoSymbols, 'VOO', 'QQQM'];
const marketQuotes = new Map();
const quoteErrors = new Map();
let displayedQuotes = [];
let quoteLoading = false;
let quoteRequestedAt = 0;
let quoteRequestId = 0;

function supportsQuote(asset) {
  return asset.currency === 'USD' && marketSymbols.includes(asset.symbol) && (cryptoSymbols.includes(asset.symbol) || cloud);
}

function renderOverviewPnl() {
  for (const { assets, value, coverage } of overviewValuations) {
    const positions = assets.filter(({ totals }) => totals.holding > 0);
    const available = positions.filter(({ asset }) => supportsQuote(asset) && marketQuotes.has(asset.symbol));
    const pnl = positions.length && !available.length ? null :
      available.reduce((sum, { asset, totals }) => sum + marketQuotes.get(asset.symbol).price * totals.holding - totals.cost, 0);
    value.textContent = format(pnl);
    value.className = tone(pnl);
    if (!positions.length) coverage.textContent = '暂无持仓';
    else if (!available.length) coverage.textContent = '暂无可用报价';
    else if (available.length < positions.length) {
      coverage.textContent = `仅计 ${available.map(({ asset }) => asset.symbol).join('、')}（${available.length}/${positions.length} 项持仓）`;
    } else coverage.textContent = '已覆盖全部持仓';
    if (available.some(({ asset }) => quoteErrors.has(asset.symbol))) coverage.textContent += ' · 含上次报价';
  }
}

let costComparison;

function renderCostValuation() {
  if (!costComparison) return;
  const { asset, holding, entries } = costComparison;
  const quote = supportsQuote(asset) ? marketQuotes.get(asset.symbol) : undefined;
  for (const { cost, cell } of entries) {
    const pnl = holding === 0 ? 0 : quote ? holding * quote.price - cost : null;
    cell.textContent = format(pnl);
    cell.className = tone(pnl);
  }
  $('cost-quote-note').textContent = !holding ? '当前无持仓' : !quote ? '暂无可用报价' :
    `成交于 ${quoteTime.format(quote.time)}${quoteErrors.has(asset.symbol) ? ' · 使用上次报价' : ''}`;
}

function renderCostComparison(asset, totals, methods) {
  $('cost-methods-currency').textContent = asset.currency;
  const entries = [];
  $('cost-method-rows').replaceChildren(...methods.map(method => {
    const row = element('tr');
    const name = element('th', method.name);
    name.scope = 'row';
    const cell = element('td');
    row.append(name, element('td', format(method.cost)), element('td', format(method.average, price)),
      element('td', format(method.realized), tone(method.realized)), cell);
    entries.push({ cost: method.cost, cell });
    return row;
  }));
  costComparison = { asset, holding: totals.holding, entries };
  renderCostValuation();
}

function saleComparison(trade, methods) {
  const cell = element('td');
  if (trade.profit === null) {
    cell.textContent = '—';
    return cell;
  }
  const disclosure = element('details', undefined, 'sale-comparison');
  disclosure.append(element('summary', format(trade.profit), tone(trade.profit)));
  const list = element('dl');
  for (const method of methods) {
    const result = method.sales.get(trade.id);
    const outcome = element('dd', `成本 ${format(result.cost)} · 盈亏 ${format(result.profit)}`, tone(result.profit));
    list.append(element('dt', method.name), outcome);
  }
  disclosure.append(list);
  cell.append(disclosure);
  return cell;
}

function renderQuote() {
  const content = $('market-quotes');
  content.replaceChildren(...displayedQuotes.map(({ asset, totals }) => {
    const { symbol } = asset;
    const quote = marketQuotes.get(symbol);
    const error = quoteErrors.get(symbol);
    const value = quote && totals ? quote.price * totals.holding : null;
    const pnl = value === null ? null : value - totals.cost;
    const row = element('section', undefined, 'market-quote-row');
    const metrics = element('dl', undefined, 'portfolio-metrics');
    for (const [label, amount, color] of [
      ['最新价（USD）', quote?.price ?? null], ['估算市值（USD）', value], ['未实现盈亏（USD）', pnl, tone(pnl)]
    ]) {
      const pair = element('div');
      pair.append(element('dt', label), element('dd', format(amount), color));
      metrics.append(pair);
    }
    const source = cryptoSymbols.includes(symbol) ? 'Coinbase' : 'Alpaca · IEX 单交易所';
    const status = quote ? `${source} · 成交于 ${quoteTime.format(quote.time)}${error ? ' · 更新失败，显示上次报价' : ''}` :
      error === 'not_configured' ? 'Alpaca 行情密钥尚未配置。' :
      error === 'provider_auth' ? 'Alpaca 拒绝了行情请求，请检查密钥。' :
      error ? `${source} 行情暂不可用。` : `正在加载 ${source} 行情…`;
    row.append(element('h3', symbol, 'market-symbol'), metrics, element('p', status, 'market-quote-status'));
    return row;
  }));
  $('refresh-quote').disabled = quoteLoading;
  $('refresh-quote').setAttribute('aria-busy', String(quoteLoading));
  renderOverviewPnl();
  renderCostValuation();
}

async function fetchCryptoQuote(symbol) {
  const response = await fetch(`https://api.exchange.coinbase.com/products/${symbol}-USD/ticker`, {
    cache: 'no-store', signal: AbortSignal.timeout(8000)
  });
  if (!response.ok) throw new Error('Coinbase quote request failed');
  const data = await response.json();
  return { quotes: { [symbol]: { price: Number(data.price), time: data.time } } };
}

async function fetchStockQuotes() {
  const { data, error } = await db.functions.invoke('stock-quotes', { body: {}, signal: AbortSignal.timeout(12000) });
  if (error) throw error;
  return data;
}

async function refreshQuote(force = false) {
  if ($('btc-quote').hidden || $('workspace').hidden || document.hidden || quoteLoading ||
      (!force && Date.now() - quoteRequestedAt < quoteInterval)) return;
  quoteRequestedAt = Date.now();
  quoteLoading = true;
  const run = ++quoteRequestId;
  renderQuote();
  const supported = new Set(book.assets.filter(supportsQuote).map(asset => asset.symbol));
  supported.add('ETH');
  const stocks = [...supported].filter(symbol => !cryptoSymbols.includes(symbol));
  const requests = cryptoSymbols.filter(symbol => supported.has(symbol))
    .map(symbol => [[symbol], fetchCryptoQuote(symbol)]);
  if (stocks.length) requests.push([stocks, fetchStockQuotes()]);
  await Promise.all(requests.map(async ([symbols, pending]) => {
    let result;
    try { result = await pending; } catch { result = {}; }
    if (run !== quoteRequestId) return;
    for (const symbol of symbols) {
      const current = result?.quotes?.[symbol];
      const time = Date.parse(current?.time);
      if (Number.isFinite(current?.price) && current.price > 0 && Number.isFinite(time)) {
        marketQuotes.set(symbol, { price: current.price, time });
        quoteErrors.delete(symbol);
      } else {
        quoteErrors.set(symbol, result?.code ?? 'unavailable');
      }
    }
    renderQuote();
  }));
  if (run === quoteRequestId) {
    quoteLoading = false;
    renderQuote();
  }
}

function showMarketQuotes(asset) {
  const panel = $('btc-quote');
  const assets = (asset ? [asset] : book.assets).filter(supportsQuote);
  displayedQuotes = assets.map(item => ({ asset: item, totals: calculate(item.trades) }));
  if (!asset && !assets.some(item => item.symbol === 'ETH')) {
    displayedQuotes.push({ asset: { symbol: 'ETH', currency: 'USD' }, totals: null });
  }
  displayedQuotes.sort((a, b) => marketSymbols.indexOf(a.asset.symbol) - marketSymbols.indexOf(b.asset.symbol));
  panel.hidden = !displayedQuotes.length;
  if (panel.hidden) return;
  $('quote-title').textContent = asset ? `${asset.symbol} 行情` : '最新行情';
  if (asset) $('metrics').after(panel);
  else $('overview').before(panel);
  renderQuote();
  void refreshQuote();
}

$('refresh-quote').onclick = () => refreshQuote(true);
document.addEventListener('visibilitychange', () => refreshQuote());
setInterval(() => refreshQuote(), quoteInterval);

function localBookForMigration() {
  if (!cloud || revision !== 0 || !owner) return null;
  try {
    const saved = localStorage.getItem(storageKey);
    return saved ? validate(JSON.parse(saved)) : null;
  } catch {
    return null;
  }
}

$('migrate').onclick = async () => {
  const source = localBookForMigration();
  if (!source?.assets.length) return;
  const id = owner;
  const confirmed = await confirmAction('迁移本机账本', '把此浏览器的资产和交易复制到当前登录的 Supabase 账号？');
  if (!confirmed || owner !== id || revision !== 0) return;
  await perform(() => source, false, undefined, '本机账本已迁入云端');
};

function render() {
  if (selected && !active()) selected = undefined;
  const asset = active();
  $('assets').hidden = book.assets.length === 0;
  $('assets').replaceChildren(...book.assets.map(item => {
    const tab = button(undefined, () => navigate(item.id), 'asset-nav-item');
    const tile = element('span', initials(item.symbol), 'asset-tile');
    tile.setAttribute('aria-hidden', 'true');
    tab.append(tile, element('span', item.symbol, 'rail-label asset-code'));
    tab.setAttribute('aria-label', item.symbol);
    tab.title = item.symbol;
    tab.setAttribute('aria-pressed', item.id === selected);
    return tab;
  }));
  $('show-overview').setAttribute('aria-pressed', !asset);
  $('backup-tools').hidden = Boolean(asset);
  $('view-title').textContent = asset ? '资产与交易' : '资产概览';
  const migration = localBookForMigration();
  const canMigrate = Boolean(migration?.assets.length);
  $('local-migration').hidden = !canMigrate;
  if (canMigrate) {
    const trades = migration.assets.reduce((count, item) => count + item.trades.length, 0);
    $('migration-count').textContent = `此浏览器有 ${migration.assets.length} 项资产、${trades} 笔交易。迁移会保留本机副本。`;
  }
  $('empty').hidden = book.assets.length > 0 || canMigrate;
  $('overview').hidden = Boolean(asset) || book.assets.length === 0;
  $('detail').hidden = !asset;
  costComparison = undefined;
  showMarketQuotes(asset);
  if (!asset) { lastAsset = undefined; renderOverview(); return; }
  const swap = lastAsset !== asset.id;
  const firstView = !viewed.has(asset.id);
  lastAsset = asset.id;
  viewed.add(asset.id);
  $('detail').classList.remove('swap');
  $('rows').classList.remove('rows-in');
  void $('detail').offsetWidth;
  $('detail').classList.toggle('swap', swap);
  $('rows').classList.add('rows-in');
  $('asset-tile').textContent = initials(asset.symbol);
  const totals = calculate(asset.trades);
  const methods = compareCostMethods(totals);
  renderCostComparison(asset, totals, methods);
  $('asset-title').textContent = asset.symbol;
  $('currency').textContent = asset.currency;
  const metrics = [
    ['当前持仓', totals.holding, number],
    ['持仓均价', totals.average, price],
    ['累计已实现盈亏', totals.realized, money, tone(totals.realized), true],
    ['净回本价', totals.breakeven, price, '', true],
    ['当前持仓成本', totals.cost, money],
    ['累计买入成交额', totals.buys, money],
    ['累计卖出成交额', totals.sells, money],
    ['累计手续费', totals.fees, money]
  ];
  $('metrics').replaceChildren(...metrics.map(([label, value, formatter, color, highlight]) => {
    const card = element('div', undefined, highlight ? 'metric highlight' : 'metric');
    const figure = element('strong', format(value, formatter), color);
    if (firstView) countIn(figure, value, formatter);
    card.append(element('span', label), figure);
    return card;
  }));
  const enabledCount = totals.rows.filter(trade => trade.enabled !== false).length;
  $('count').textContent = `${totals.rows.length} 笔 · ${enabledCount} 笔生效 · ${asset.currency}`;
  $('no-trades').hidden = totals.rows.length > 0;
  $('table-area').hidden = totals.rows.length === 0;
  $('rows').replaceChildren(...totals.rows.map(trade => {
    const row = element('tr');
    row.append(element('td', trade.date));
    const sideCell = element('td');
    sideCell.append(element('span', trade.side === 'buy' ? '买入' : '卖出', `side ${trade.side}`));
    const quantity = element('td', format(trade.quantity, number));
    const gross = element('td', format(trade.gross, price));
    if (trade.netQuantity !== trade.quantity) {
      quantity.append(element('small', `${trade.side === 'buy' ? '到账' : '扣减'} ${format(trade.netQuantity, number)}`, 'trade-net'));
    }
    if (trade.cash !== trade.gross) {
      gross.append(element('small', `${trade.side === 'buy' ? '实付' : '实收'} ${format(trade.cash, price)}`, 'trade-net'));
    }
    const feeUnit = trade.feeCurrency === 'asset' ? asset.symbol : asset.currency;
    const status = element('td', undefined, 'trade-enabled');
    const checkbox = element('input');
    checkbox.type = 'checkbox';
    checkbox.checked = trade.enabled !== false;
    checkbox.setAttribute('aria-label', `${trade.date} ${trade.side === 'buy' ? '买入' : '卖出'} ${format(trade.quantity, number)} 份是否生效`);
    checkbox.onchange = () => {
      const enabled = checkbox.checked;
      perform(draft => {
        const target = draft.assets.find(item => item.id === asset.id).trades.find(item => item.id === trade.id);
        target.enabled = enabled;
      }, false, undefined, enabled ? '交易已生效' : '交易已停用');
    };
    status.append(checkbox);
    row.classList.toggle('trade-disabled', !checkbox.checked);
    row.append(sideCell, quantity, element('td', format(trade.price, price)),
      element('td', format(trade.change, percent), tone(trade.change)), gross,
      element('td', `${format(trade.fee, number)} ${feeUnit}`), saleComparison(trade, methods));
    const actions = element('td');
    actions.append(button('编辑', () => { row.dataset.selected = ''; editTrade(asset, trade); }), button('删除', async () => {
      if (await confirmAction('删除交易', `删除 ${trade.date} 这笔记录？`)) perform(draft => {
        const target = draft.assets.find(item => item.id === asset.id);
        target.trades = target.trades.filter(item => item.id !== trade.id);
      }, false, undefined, '交易已删除');
    }, 'danger'));
    row.append(actions, status);
    return row;
  }));
}
async function loadRemote(id) {
  const { data, error } = await db.from('dca_books').select('book, revision').eq('owner_id', id).maybeSingle();
  if (error) throw error;
  return { book: data ? validate(data.book) : empty(), revision: data?.revision ?? 0 };
}
async function save(draft) {
  validate(draft);
  if (!cloud) {
    localStorage.setItem(storageKey, JSON.stringify(draft));
  } else {
    const id = owner;
    const query = revision
      ? db.from('dca_books').update({ book: draft, revision: revision + 1 }).eq('owner_id', id).eq('revision', revision)
      : db.from('dca_books').insert({ owner_id: id, book: draft });
    const { data, error } = await query.select('revision').maybeSingle();
    if (owner !== id) throw new Error('登录状态已变化，请重新操作。');
    if (error && error.code !== '23505') throw error;
    if (!data) {
      Object.assign(state, await loadRemote(id));
      throw new Error('账本在另一设备上已更新。已载入最新记录，请核对后重新操作。');
    }
    revision = data.revision;
  }
  book = draft;
}
const state = {
  set book(value) { book = value; },
  set revision(value) { revision = value; }
};
function setBusy(value) {
  busy = value;
  $('workspace').inert = value;
  $('asset-nav').inert = value;
  $('logout').disabled = value;
  $('submit').disabled = value;
}
async function perform(change, inDialog = false, nextSelection, feedback = '已保存') {
  if (busy) return;
  setBusy(true);
  message('');
  message('', 'form-error');
  try {
    const draft = structuredClone(book);
    await save(change(draft) ?? draft);
    if (nextSelection) selected = nextSelection;
    if (inDialog) $('editor').close();
    render();
    toast(feedback);
  } catch (error) {
    message(error.message || '操作失败，请重试。', inDialog ? 'form-error' : 'status');
    render();
  } finally {
    setBusy(false);
  }
}
function showEditor(title, fields, submit) {
  $('dialog-title').textContent = title;
  $('fields').replaceChildren(...fields);
  message('', 'form-error');
  editor = submit;
  $('editor').showModal();
}
function field(label, name, type, value, attributes = {}) {
  const node = element('label', label);
  const input = element('input');
  Object.assign(input, { name, type, value, required: true }, attributes);
  node.append(input);
  return node;
}
function select(label, name, choices, value) {
  const node = element('label', label);
  const input = element('select');
  input.name = name;
  for (const [key, label] of choices) {
    const option = element('option', label);
    option.value = key;
    input.append(option);
  }
  input.value = value;
  const control = element('span', undefined, 'select-control');
  control.append(input, icon('chevron-down'));
  node.append(control);
  return node;
}
function addAsset() {
  showEditor('添加资产', [
    field('资产代码', 'symbol', 'text', '', { placeholder: '例如 BTC、QQQM、VOO', maxLength: 20 }),
    select('计价币种', 'currency', ['USD', 'CNY', 'HKD', 'USDT'].map(code => [code, code]), 'USD')
  ], values => {
    const asset = { id: uid(), symbol: values.get('symbol').trim().toUpperCase(), currency: values.get('currency'), trades: [] };
    return perform(draft => { draft.assets.push(asset); }, true, asset.id);
  });
}
function today() {
  const now = new Date();
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 10);
}
function parseFee(value) {
  const normalized = value.trim().replace(',', '.');
  return normalized === '' ? NaN : Number(normalized);
}

function editTrade(asset, trade) {
  if (!asset) return;
  const amount = element('p', undefined, 'trade-preview');
  amount.setAttribute('aria-live', 'polite');
  const fields = [
    field('日期', 'date', 'date', trade?.date ?? today()),
    select('方向', 'side', [['buy', '买入'], ['sell', '卖出']], trade?.side ?? 'buy'),
    field('成交份额（扣费前）', 'quantity', 'number', trade?.quantity ?? '', { min: '0.00000000001', step: 'any' }),
    field(`成交价（${asset.currency}）`, 'price', 'number', trade?.price ?? '', { min: '0', step: 'any' }),
    field('手续费', 'fee', 'text', new Intl.NumberFormat('en-US', { useGrouping: false, maximumSignificantDigits: 21 }).format(trade?.fee ?? 0), {
      inputMode: 'decimal', pattern: '(?:[0-9]+(?:[.,][0-9]*)?|[.,][0-9]+)',
      title: '请输入非负小数，例如 0.01'
    }),
    select('手续费扣款方式', 'feeCurrency', [
      ['', '请选择扣款方式'],
      ['quote', `按金额扣款（${asset.currency}）`],
      ['asset', `按份额扣款（${asset.symbol}）`]
    ], trade ? (trade.feeCurrency ?? 'quote') : ''),
    amount
  ];
  const preview = () => {
    const inputs = $('edit-form').elements;
    const quantity = inputs.quantity.valueAsNumber;
    const unitPrice = inputs.price.valueAsNumber;
    const fee = parseFee(inputs.fee.value);
    const feeMethod = inputs.feeCurrency;
    feeMethod.required = fee > 0;
    if (!(quantity > 0 && quantity <= 1e7 && unitPrice > 0 && unitPrice <= 1e12 && fee >= 0 && fee <= 1e12) ||
        (feeMethod.value === 'asset' && fee > 1e7)) {
      amount.textContent = '成交金额 —';
      return;
    }
    if (fee > 0 && !feeMethod.value) {
      amount.textContent = '选择手续费扣款方式后，可查看实付、实收及份额。';
      return;
    }
    const side = inputs.side.value;
    const { gross, netQuantity, cash } = tradeAmounts({ quantity, price: unitPrice, fee, side, feeCurrency: feeMethod.value });
    const buy = side === 'buy';
    amount.replaceChildren(
      element('span', `成交金额 ${format(gross, price)} ${asset.currency}`),
      element('span', `${buy ? '到账' : '扣减'}份额 ${format(netQuantity, number)} ${asset.symbol}`),
      element('span', `${buy ? '实付' : '实收'}金额 ${format(cash, price)} ${asset.currency}`)
    );
  };
  for (const control of fields.slice(1, 6)) control.addEventListener('input', preview);
  showEditor(trade ? '编辑交易' : '记一笔', fields, values => perform(draft => {
    const target = draft.assets.find(item => item.id === asset.id);
    if (!target) throw new Error('该资产已删除，请关闭窗口。');
    const index = trade ? target.trades.findIndex(item => item.id === trade.id) : -1;
    if (trade && index < 0) throw new Error('该记录已删除，请关闭窗口。');
    const update = {
      enabled: trade?.enabled ?? true,
      id: trade?.id ?? uid(), order: trade?.order ?? draft.next++, date: values.get('date'),
      side: values.get('side'), quantity: Number(values.get('quantity')),
      price: Number(values.get('price')), fee: parseFee(values.get('fee')), feeCurrency: values.get('feeCurrency') || 'quote'
    };
    if (trade) target.trades[index] = update;
    else target.trades.push(update);
  }, true));
  preview();
}

$('add-asset').onclick = $('first-asset').onclick = addAsset;
$('add-trade').onclick = () => editTrade(active());
$('delete-asset').onclick = async () => {
  const asset = active();
  if (asset && await confirmAction('删除资产', `删除 ${asset.symbol} 及其全部 ${asset.trades.length} 笔记录？`)) {
    perform(draft => { draft.assets = draft.assets.filter(item => item.id !== asset.id); }, false, undefined, '资产已删除');
  }
};
$('close').onclick = $('cancel').onclick = () => { if (!busy) $('editor').close(); };
$('editor').onclose = () => document.querySelector('[data-selected]')?.removeAttribute('data-selected');
$('editor').oncancel = event => { if (busy) event.preventDefault(); };
$('edit-form').onsubmit = event => {
  event.preventDefault();
  if (!busy) editor(new FormData(event.currentTarget));
};
$('export').onclick = () => {
  const url = URL.createObjectURL(new Blob([JSON.stringify(book, null, 2)], { type: 'application/json' }));
  const link = element('a');
  link.href = url;
  link.download = `定投账本-${today()}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};
$('import').onclick = () => $('backup').click();
$('backup').onchange = async event => {
  const file = event.currentTarget.files[0];
  event.currentTarget.value = '';
  if (!file || busy) return;
  try {
    const restored = validate(JSON.parse(await file.text()));
    if (await confirmAction('导入备份', `导入 ${restored.assets.length} 项资产并替换当前账本？`)) await perform(() => restored, false, undefined, '备份已导入');
  } catch (error) { message(`导入失败。 ${error.message}`); }
};

async function applySession(session) {
  const run = ++authRun;
  const id = session?.user.id;
  if (id && owner === id && !$('workspace').hidden) return;
  quoteRequestId++;
  quoteLoading = false;
  quoteRequestedAt = 0;
  marketQuotes.clear();
  quoteErrors.clear();
  owner = id;
  selected = undefined;
  book = empty();
  revision = 0;
  $('workspace').hidden = true;
  $('asset-nav').hidden = true;
  $('editor').close();
  $('confirmation').close('cancel');
  $('auth').hidden = Boolean(id);
  $('logout').hidden = !id;
  if (!id) return;
  try {
    const latest = await loadRemote(id);
    if (run !== authRun) return;
    Object.assign(state, latest);
    render();
    $('workspace').hidden = false;
    $('asset-nav').hidden = false;
    void refreshQuote();
  } catch (error) {
    if (run === authRun) message(`读取云端账本失败。 ${error.message}`);
  }
}
async function start() {
  $('mode').textContent = cloud ? '云端账本' : '本机账本';
  if (!cloud) {
    const saved = localStorage.getItem(storageKey);
    if (saved) book = validate(JSON.parse(saved));
    render();
    $('workspace').hidden = false;
    $('asset-nav').hidden = false;
    void refreshQuote();
    return;
  }
  const { createClient } = await import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.89.0/+esm');
  db = createClient(config.supabaseUrl, config.supabasePublishableKey, { auth: { detectSessionInUrl: false } });
  db.auth.onAuthStateChange((_event, session) => { setTimeout(() => applySession(session), 0); });
  $('login').onsubmit = async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const submit = form.querySelector('button');
    submit.disabled = true;
    message('');
    try {
      const { error } = await db.auth.signInWithPassword({ email: values.get('email'), password: values.get('password') });
      if (error) throw error;
      form.reset();
    } catch (error) {
      message(`登录失败。 ${error.message}`);
    } finally {
      submit.disabled = false;
    }
  };
  $('logout').onclick = async () => {
    message('');
    try {
      const { error } = await db.auth.signOut({ scope: 'local' });
      if (error) throw error;
    } catch (error) { message(error.message); }
  };
}
start().catch(error => message(`无法打开账本。 ${error.message}`));
