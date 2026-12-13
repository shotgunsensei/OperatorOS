type Data = Record<string, string | number | boolean | null>;
type Stage = {status:string; data:Data};

function strict(raw: unknown, keys: readonly string[]): Data {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('CONSIGNMENT_FIELDS_INVALID');
  const row = raw as Data;
  if (Object.keys(row).length !== keys.length || keys.some(key => !Object.hasOwn(row, key))) throw new Error('CONSIGNMENT_FIELDS_INVALID');
  return row;
}
function textField(value: Data[string], max: number) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) throw new Error('CONSIGNMENT_FIELDS_INVALID');
  return value.trim();
}
function integer(value: Data[string], min: number, max: number) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) throw new Error('CONSIGNMENT_FIELDS_INVALID');
  return value;
}
function date(value: Data[string]) {
  const day = textField(value, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('CONSIGNMENT_DATE_INVALID');
  const parsed = new Date(day + 'T00:00:00Z');
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== day) throw new Error('CONSIGNMENT_DATE_INVALID');
  return day;
}
const dollarsLimit = 99_999_999;

function parseStock(raw:unknown):Data {
  const keys=['consignorId','sku','askingPriceCents','consignorShareBps','saleCents','saleDate','settledDate','settlementReference'];
  const hasAgreement=typeof raw==='object'&&raw!==null&&Object.hasOwn(raw,'agreementId');
  const row=strict(raw,hasAgreement?[...keys,'agreementId','agreementEffectiveOn']:keys);
  return {
    consignorId: textField(row.consignorId, 36),
    sku: textField(row.sku, 48),
    askingPriceCents: integer(row.askingPriceCents, 1, dollarsLimit),
    consignorShareBps: integer(row.consignorShareBps, 0, 10_000),
    saleCents: row.saleCents === null ? null : integer(row.saleCents, 1, dollarsLimit),
    saleDate: row.saleDate === null ? null : date(row.saleDate),
    settledDate: row.settledDate === null ? null : date(row.settledDate),
    settlementReference: row.settlementReference === null ? null : textField(row.settlementReference, 90),
    ...(hasAgreement?{agreementId:textField(row.agreementId,36),agreementEffectiveOn:date(row.agreementEffectiveOn)}:{}),
  };
}

function validateStock(next: Stage, current?:Stage) {
  const data = next.data;
  const sold = next.status === 'sold' || next.status === 'settled';
  if (sold ? data.saleCents === null || !data.saleDate : data.saleCents !== null || data.saleDate !== null) throw new Error('Enter the sale date and positive item proceeds when recording a sale.');
  if (next.status === 'settled') {
    if (typeof data.settledDate !== 'string' || typeof data.saleDate !== 'string' || data.settledDate < data.saleDate || !data.settlementReference) throw new Error('Use a settlement date on or after the sale and include an external receipt reference.');
  } else if (data.settledDate !== null || data.settlementReference !== null) throw new Error('Settlement fields are only available when recording a settlement.');
  if (!current) return;
  if (['consignorShareBps','agreementId','agreementEffectiveOn'].some(key=>current.data[key]!==data[key]))
    throw new Error('The consignor split and its agreement are frozen at intake.');
  const immutable = current.status === 'settled' ? Object.keys(data)
    : current.status === 'sold' ? ['consignorId','sku','askingPriceCents','consignorShareBps','saleCents','saleDate'] : ['consignorId'];
  if (immutable.some(key => current.data[key] !== data[key])) throw new Error('Recorded sale facts and the original consignor cannot be changed.');
}

export const consignmentContract = {
  pos_review: {
    initial:'recorded', managerOnly:true, transitions:{recorded:[]},
    parse(raw:unknown):Data {
      const r=strict(raw,['sourceSha256','totalRows','reviewed','duplicates','conflicts','invalid','unresolved','saleBasisCents','refundBasisCents']);
      if(typeof r.sourceSha256!=='string'||!/^[0-9a-f]{64}$/.test(r.sourceSha256))throw new Error('CONSIGNMENT_FINGERPRINT_INVALID');
      const totalRows=integer(r.totalRows,1,1000);
      const breakdown=['reviewed','duplicates','conflicts','invalid','unresolved'].map(k=>integer(r[k],0,totalRows));
      if(breakdown.reduce((a,b)=>a+b,0)!==totalRows)throw new Error('CONSIGNMENT_REVIEW_COUNTS_INVALID');
      const saleBasisCents=integer(r.saleBasisCents,0,breakdown[0]*100_000_000),refundBasisCents=integer(r.refundBasisCents,0,breakdown[0]*100_000_000);
      if(saleBasisCents+refundBasisCents>breakdown[0]*100_000_000||saleBasisCents+refundBasisCents<breakdown[0])throw new Error('CONSIGNMENT_REVIEW_TOTALS_INVALID');
      return {...r,saleBasisCents,refundBasisCents};
    },
    validateState(_next:Stage,current?:Stage){if(current)throw new Error('A recorded POS review receipt cannot be rewritten.');},
  },
  consignor: {
    parse(raw:unknown):Data {
      const row = strict(raw, ['reference']);
      return {reference:textField(row.reference, 80)};
    },
    initial: 'active',
    transitions: {active: []},
  },
  consignor_agreement: {
    parse(raw:unknown):Data {
      const row=strict(raw,['consignorId','effectiveOn','consignorShareBps']);
      return {consignorId:textField(row.consignorId,36),effectiveOn:date(row.effectiveOn),consignorShareBps:integer(row.consignorShareBps,0,10_000)};
    },
    initial:'recorded',managerWriteOnly:true,transitions:{recorded:[]},
    parent:{kind:'consignor',field:'consignorId'},
    validateState(_next:Stage,current?:Stage) {
      if(current)throw new Error('Agreements are immutable. Record a later effective date to change a split.');
    },
  },
  stock_item: {
    parse: parseStock,
    initial: 'received',
    transitions: {received:['on_floor','returned'],on_floor:['sold','returned'],sold:['settled'],settled:[],returned:[]},
    parent: {kind:'consignor',field:'consignorId'},
    validateState: validateStock,
  },
};
