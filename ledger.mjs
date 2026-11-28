export const uid = () => crypto.randomUUID();
export const empty = () => ({ assets: [], next: 1 });
const precision = 1e11;
const qty = value => BigInt(value.toFixed(11).replace('.', ''));
const fromUnits = units => Number(units) / precision;
const hasQuantityPrecision = value => Math.abs(value - fromUnits(qty(value))) <= Number.EPSILON * Math.abs(value);

export function tradeAmounts(trade) {
  const gross = trade.quantity * trade.price;
  const feeInAsset = trade.feeCurrency === 'asset';
  const feeUnits = feeInAsset ? qty(trade.fee) : 0n;
  const cashFee = feeInAsset ? 0 : trade.fee;
  const buy = trade.side === 'buy';
  const units = qty(trade.quantity) + (buy ? -feeUnits : feeUnits);
  return {
    gross, units, netQuantity: fromUnits(units),
    cash: gross + (buy ? cashFee : -cashFee),
    feeValue: feeInAsset ? trade.fee * trade.price : trade.fee
  };
}

export function calculate(trades) {
  let units = 0n, cost = 0, realized = 0, buys = 0, sells = 0, fees = 0, previous = null;
  const rows = [...trades].sort((a, b) => a.date.localeCompare(b.date) || a.order - b.order).map(trade => {
    const { units: quantity, gross, cash, feeValue } = tradeAmounts(trade);
    if (trade.enabled === false) {
      return { ...trade, gross, profit: null, change: null, cash, netQuantity: fromUnits(quantity) };
    }
    let profit = null, soldCost = null;
    if (trade.side === 'buy') {
      if (quantity <= 0) throw new Error(`${trade.date} 的买入手续费必须小于成交份额。`);
      units += quantity;
      cost += cash;
      buys += gross;
    } else {
      if (quantity > units) throw new Error(`${trade.date} 的卖出份额超过当时持仓，请检查买入记录是否生效，或调整交易日期及份额。`);
      soldCost = cost * (Number(quantity) / Number(units));
      profit = cash - soldCost;
      realized += profit;
      units -= quantity;
      cost = units ? cost - soldCost : 0;
      sells += gross;
    }
    fees += feeValue;
    const change = previous === null ? null : trade.price / previous - 1;
    previous = trade.price;
    return { ...trade, gross, profit, soldCost, change, cash, netQuantity: fromUnits(quantity) };
  });
  const holding = fromUnits(units);
  return {
    holding, cost, realized, buys, sells, fees, previous,
    average: holding ? cost / holding : null,
    breakeven: holding ? (cost - realized) / holding : null,
    rows: rows.reverse()
  };
}

export function compareCostMethods(average) {
  const chronological = [...average.rows].reverse().filter(trade => trade.enabled !== false);
  const methods = [
    { name: '移动加权平均', ...average, sales: new Map(chronological
      .filter(trade => trade.side === 'sell')
      .map(trade => [trade.id, { cost: trade.soldCost, profit: trade.profit }])) }
  ];
  const lots = [];
  const sales = new Map();
  let realized = 0;
  for (const trade of chronological) {
    const { units, cash } = tradeAmounts(trade);
    if (trade.side === 'buy') {
      lots.push({ units, cost: cash });
      continue;
    }
    let remaining = units, cost = 0;
    while (remaining > 0n) {
      const lot = lots.at(-1);
      const taken = remaining < lot.units ? remaining : lot.units;
      const allocated = taken === lot.units ? lot.cost : lot.cost * (Number(taken) / Number(lot.units));
      cost += allocated;
      remaining -= taken;
      lot.units -= taken;
      lot.cost -= allocated;
      if (lot.units === 0n) lots.pop();
    }
    const profit = cash - cost;
    realized += profit;
    sales.set(trade.id, { cost, profit });
  }
  const cost = lots.reduce((sum, lot) => sum + lot.cost, 0);
  methods.push({ name: 'LIFO', cost, realized, average: average.holding ? cost / average.holding : null, sales });
  return methods;
}

export function summarizePortfolio(assets) {
  const groups = new Map();
  for (const asset of assets) {
    if (!groups.has(asset.currency)) {
      groups.set(asset.currency, { currency: asset.currency, assets: [], cost: 0, realized: 0, buys: 0, sells: 0, fees: 0 });
    }
    const group = groups.get(asset.currency);
    const totals = calculate(asset.trades);
    group.assets.push({ asset, totals });
    for (const key of ['cost', 'realized', 'buys', 'sells', 'fees']) group[key] += totals[key];
  }
  return [...groups.values()].sort((a, b) => a.currency.localeCompare(b.currency));
}

const validDate = date => {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = new Date(date);
  return Number.isFinite(+parsed) && parsed.toISOString().slice(0, 10) === date;
};
export function validate(book) {
  const assert = (condition, message) => { if (!condition) throw new Error(message); };
  assert(book && Array.isArray(book.assets) && Number.isSafeInteger(book.next) && book.next > 0, '账本格式无效。');
  const symbols = new Set(), ids = new Set(), orders = new Set();
  const validId = id => typeof id === 'string' && /^[a-zA-Z0-9-]{1,64}$/.test(id) && !ids.has(id);
  for (const asset of book.assets) {
    assert(asset && validId(asset.id) && typeof asset.symbol === 'string' &&
      /^[A-Z0-9][A-Z0-9. /_-]{0,19}$/.test(asset.symbol) && !symbols.has(asset.symbol) &&
      ['USD', 'CNY', 'HKD', 'USDT'].includes(asset.currency) && Array.isArray(asset.trades), '资产格式无效或代码重复。');
    ids.add(asset.id);
    symbols.add(asset.symbol);
    for (const trade of asset.trades) {
      assert(trade && validId(trade.id) && validDate(trade.date) && ['buy', 'sell'].includes(trade.side) &&
        Number.isSafeInteger(trade.order) && trade.order > 0 && trade.order < book.next && !orders.has(trade.order) &&
        Number.isFinite(trade.quantity) && trade.quantity > 0 && trade.quantity <= 1e7 &&
        hasQuantityPrecision(trade.quantity) && qty(trade.quantity) > 0n &&
        Number.isFinite(trade.price) && trade.price > 0 && trade.price <= 1e12 &&
        Number.isFinite(trade.fee) && trade.fee >= 0 && trade.fee <= 1e12, '交易格式无效，请检查日期、数值和份额精度（最多 11 位小数）。');
      assert(trade.enabled === undefined || typeof trade.enabled === 'boolean', '交易生效状态无效。');
      assert(trade.feeCurrency === undefined || ['asset', 'quote'].includes(trade.feeCurrency), '手续费币种无效。');
      assert(trade.feeCurrency !== 'asset' || (trade.fee <= 1e7 &&
        hasQuantityPrecision(trade.fee)),
      '用资产支付的手续费最多支持 11 位小数。');
      ids.add(trade.id);
      orders.add(trade.order);
    }
    calculate(asset.trades);
  }
  return book;
}
