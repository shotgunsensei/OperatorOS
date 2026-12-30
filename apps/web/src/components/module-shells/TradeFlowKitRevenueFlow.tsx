'use client';
import TradeFlowKitFieldDraftReview from './TradeFlowKitFieldDraftReview';
import TradeFlowKitQuoteFollowup from './TradeFlowKitQuoteFollowup';
import TradeFlowKitExecutionHandoff from './TradeFlowKitExecutionHandoff';
import {quoteRevisionTotals,matchesQuoteRevision} from './tradeflow-quote-revision';

import SharedCustomerPicker from './SharedCustomerPicker';

import CoreSuiteSection from './CoreSuiteSection';
import TradeFlowKitRecordPicker from './TradeFlowKitRecordPicker';
import { useAuth } from '@/components/AuthProvider';

import React, { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Archive, BriefcaseBusiness, FileText, FileUp, Link2, Pencil, Plus, Receipt, Trash2, Users, X, type LucideIcon } from 'lucide-react';
import {
  moduleShellApi,
  getActiveTenantId,
  type TradeFlowKitCustomer,
  type TradeFlowKitCustomerImportResult,
  type TradeFlowKitCustomerImportRow,
  type TradeFlowKitInvoiceImportRow,
  type TradeFlowKitInvoice,
  type TradeFlowKitJob,
  type TradeFlowKitJobImportRow,
  type TradeFlowKitLineItem,
  type TradeFlowKitQuote,
  type TradeFlowKitRecordImportResult,
  type TradeFlowKitRevenueResponse,
  type TradeFlowKitRevenueKind,
  type TradeFlowKitRevenueRelated,
} from '@/lib/auth';

const c = {
  ink: 'var(--tfk-foreground)',
  muted: 'var(--tfk-muted-foreground)',
  panel: 'var(--tfk-panel)',
  soft: 'var(--tfk-panel-soft)',
  border: 'var(--tfk-border)',
  primary: 'var(--tfk-primary)',
  blue: 'var(--tfk-blue)',
  red: 'var(--tfk-danger)',
  gold: 'var(--tfk-warning)',
};
const empty: TradeFlowKitRevenueResponse = { customers: [], jobs: [], quotes: [], invoices: [] };
const money = (cents: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(cents / 100);
const customerImportColumns = ['name', 'email', 'phone', 'address', 'notes'] as const;
const jobImportColumns = ['customername', 'title', 'description', 'status', 'priority', 'scheduledstart', 'scheduledend', 'internalnotes'] as const;
const invoiceImportColumns = ['invoiceref', 'customername', 'status', 'duedate', 'taxrate', 'discount', 'notes', 'itemdescription', 'itemqty', 'itemunitprice'] as const;

function parseCsvTable(value: string, input: {
  label: string; allowedColumns: readonly string[]; requiredColumns: readonly string[];
}): Array<Record<string, string>> {
  const records: string[][] = [];
  let record: string[] = [];
  let field = '';
  let quoted = false;
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index];
    if (quoted) {
      if (character === '"' && value[index + 1] === '"') { field += '"'; index += 1; }
      else if (character === '"') quoted = false;
      else field += character;
    } else if (character === '"') quoted = true;
    else if (character === ',') { record.push(field); field = ''; }
    else if (character === '\n') {
      record.push(field.replace(/\r$/, ''));
      if (record.some(cell => cell.trim())) records.push(record);
      record = []; field = '';
    } else field += character;
  }
  if (quoted) throw new Error('The CSV contains an unterminated quoted field.');
  record.push(field.replace(/\r$/, ''));
  if (record.some(cell => cell.trim())) records.push(record);
  if (records.length < 2) throw new Error(`The CSV needs a header and at least one ${input.label} row.`);

  const headers = records[0].map(header => header.replace(/^\uFEFF/, '').trim().toLocaleLowerCase('en-US'));
  const missing = input.requiredColumns.find(column => !headers.includes(column));
  if (missing) throw new Error(`The CSV header must include ${missing}.`);
  if (new Set(headers).size !== headers.length) throw new Error('The CSV contains duplicate column headers.');
  const allowed = new Set<string>(input.allowedColumns);
  const unknown = headers.filter(header => !allowed.has(header));
  if (unknown.length > 0) throw new Error(`Unsupported CSV column: ${unknown[0]}.`);
  if (records.length - 1 > 100) throw new Error(`${input.label[0].toUpperCase()}${input.label.slice(1)} imports are limited to 100 rows.`);

  return records.slice(1).map((cells, rowIndex) => {
    if (cells.length > headers.length && cells.slice(headers.length).some(cell => cell.trim())) {
      throw new Error(`CSV row ${rowIndex + 2} contains data outside the declared columns.`);
    }
    const row: Record<string, string> = {};
    headers.forEach((header, index) => { row[header] = (cells[index] ?? '').trim(); });
    return row;
  });
}

function parseCustomerCsv(value: string): TradeFlowKitCustomerImportRow[] {
  return parseCsvTable(value, { label: 'customer', allowedColumns: customerImportColumns, requiredColumns: ['name'] }).map(row => ({
      name: row.name,
      ...(row.email ? { email: row.email } : {}),
      ...(row.phone ? { phone: row.phone } : {}),
      ...(row.address ? { address: row.address } : {}),
      ...(row.notes ? { notes: row.notes } : {}),
  }));
}

function parseJobCsv(value: string): TradeFlowKitJobImportRow[] {
  return parseCsvTable(value, { label: 'job', allowedColumns: jobImportColumns, requiredColumns: ['customername', 'title'] }).map(row => ({
    customerName: row.customername,
    title: row.title,
    ...(row.description ? { description: row.description } : {}),
    ...(row.status ? { status: row.status } : {}),
    ...(row.priority ? { priority: row.priority } : {}),
    ...(row.scheduledstart ? { scheduledStart: row.scheduledstart } : {}),
    ...(row.scheduledend ? { scheduledEnd: row.scheduledend } : {}),
    ...(row.internalnotes ? { internalNotes: row.internalnotes } : {}),
  }));
}

function parseInvoiceCsv(value: string): TradeFlowKitInvoiceImportRow[] {
  return parseCsvTable(value, { label: 'invoice', allowedColumns: invoiceImportColumns, requiredColumns: ['customername', 'itemdescription'] }).map(row => ({
    ...(row.invoiceref ? { invoiceRef: row.invoiceref } : {}),
    customerName: row.customername,
    ...(row.status ? { status: row.status } : {}),
    ...(row.duedate ? { dueDate: row.duedate } : {}),
    ...(row.taxrate ? { taxRate: row.taxrate } : {}),
    ...(row.discount ? { discount: row.discount } : {}),
    ...(row.notes ? { notes: row.notes } : {}),
    itemDescription: row.itemdescription,
    ...(row.itemqty ? { itemQty: row.itemqty } : {}),
    ...(row.itemunitprice ? { itemUnitPrice: row.itemunitprice } : {}),
  }));
}

export type TradeFlowKitRevenueView = 'all' | 'customers' | 'quotes' | 'invoices' | 'payments';

type RevenueProps = {
  tenantKey: string; canWrite: boolean; canManage: boolean; view?: TradeFlowKitRevenueView;
  recordId?: string; intent?: 'new'; routePrefix?: string;
};
type PageState = { q: string; cursors: Array<string | undefined> };
const kinds = ['customers', 'quotes', 'invoices'] as const;
const initialPages = (): Record<TradeFlowKitRevenueKind, PageState> => ({
  customers: { q: '', cursors: [undefined] }, jobs: { q: '', cursors: [undefined] },
  quotes: { q: '', cursors: [undefined] }, invoices: { q: '', cursors: [undefined] },
});
const emptyRelated: TradeFlowKitRevenueRelated = { customers: [], jobs: [], invoicedQuoteIds: [] };

export default function TradeFlowKitRevenueFlow(props: RevenueProps) {
  const { user, loading, captureIdentity } = useAuth();
  const current = useMemo(() => {
    const ownsIdentity = captureIdentity(user);
    return () => ownsIdentity() && getActiveTenantId() === props.tenantKey;
  }, [captureIdentity, user, props.tenantKey]);
  const path = typeof window === 'undefined' ? '' : window.location.pathname;
  const nested = path.match(/\/(customers|quotes|invoices)\/([^/]+)$/);
  const pathKind = nested?.[1] as 'customers' | 'quotes' | 'invoices' | undefined;
  const detailKind = props.view === 'payments' ? 'invoices' : props.view === 'all' || !props.view ? pathKind : props.view;
  const detailId = props.recordId || (pathKind === detailKind && nested?.[2] !== 'new' ? nested?.[2] : undefined);
  if (loading || !user || !current()) return <p role="status">Waiting for the current account and workspace.</p>;
  return <RevenueWorkspace key={`${user.id}:${props.tenantKey}:${props.view}:${detailKind}:${detailId}:${props.intent ?? ''}`}
    {...props} detailKind={detailKind} detailId={detailId} current={current} />;
}

function RevenueWorkspace({
  tenantKey,
  canWrite,
  canManage,
  view = 'all',
  recordId,
  intent,
  routePrefix = '',
  detailKind,
  detailId,
  current,
}: RevenueProps & { detailKind?: 'customers' | 'quotes' | 'invoices'; detailId?: string; current: () => boolean }) {
  const [data, setData] = useState(empty);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [customerName, setCustomerName] = useState('');
  const [sharedCustomerId, setSharedCustomerId] = useState('');
  const [customerEmail, setCustomerEmail] = useState('');
  // Seed the route once. A later user choice survives page and mutation reloads.
  const routeSeed=useMemo(()=>{
    if(typeof window==='undefined'||view!=='quotes'||!/\/quotes\/new\/?$/.test(window.location.pathname))return null;
    const params=new URLSearchParams(window.location.search),customerId=params.get('customerId'),jobId=params.get('jobId');
    const uuid=(v:string|null)=>!!v&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v);
    return uuid(customerId)&&uuid(jobId)?{customerId:customerId!,jobId:jobId!}:null;
  },[view]);
  const [customerId, setCustomerId] = useState(routeSeed?.customerId??(detailKind === 'customers' ? detailId ?? '' : ''));
  const [jobTitle, setJobTitle] = useState('');
  const [jobId, setJobId] = useState(routeSeed?.jobId??'');
  const [customerReady, setCustomerReady] = useState(false);
  const [jobReady, setJobReady] = useState(!routeSeed);
  const [lineDescription, setLineDescription] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [unitPrice, setUnitPrice] = useState('0.00');
  const [taxRate, setTaxRate] = useState('0');
  const [documentKind, setDocumentKind] = useState<'quote' | 'invoice'>(view === 'invoices' || view === 'payments' ? 'invoice' : 'quote');
  const [documentNotes, setDocumentNotes] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [customerImportRows, setCustomerImportRows] = useState<TradeFlowKitCustomerImportRow[]>([]);
  const [customerImportName, setCustomerImportName] = useState('');
  const [customerImportKey, setCustomerImportKey] = useState('');
  const [customerImportError, setCustomerImportError] = useState<string | null>(null);
  const [customerImportResult, setCustomerImportResult] = useState<TradeFlowKitCustomerImportResult | null>(null);
  const [jobImportRows, setJobImportRows] = useState<TradeFlowKitJobImportRow[]>([]);
  const [jobImportName, setJobImportName] = useState('');
  const [jobImportKey, setJobImportKey] = useState('');
  const [jobImportError, setJobImportError] = useState<string | null>(null);
  const [jobImportResult, setJobImportResult] = useState<TradeFlowKitRecordImportResult | null>(null);
  const [invoiceImportRows, setInvoiceImportRows] = useState<TradeFlowKitInvoiceImportRow[]>([]);
  const [invoiceImportName, setInvoiceImportName] = useState('');
  const [invoiceImportKey, setInvoiceImportKey] = useState('');
  const [invoiceImportError, setInvoiceImportError] = useState<string | null>(null);
  const [invoiceImportResult, setInvoiceImportResult] = useState<TradeFlowKitRecordImportResult | null>(null);
  const [selectedInvoiceIds, setSelectedInvoiceIds] = useState<Set<string>>(new Set());
  const [bulkPaymentMethod, setBulkPaymentMethod] = useState('other');
  const [bulkPaymentReference, setBulkPaymentReference] = useState('');
  const [paymentProvider, setPaymentProvider] = useState<any>(null);
  const [publicLink, setPublicLink] = useState<string | null>(null);
  const [pages, setPages] = useState(initialPages);
  const [nextCursors, setNextCursors] = useState<Partial<Record<TradeFlowKitRevenueKind, string | null>>>({});
  const [related, setRelated] = useState(emptyRelated);
  const [loaded, setLoaded] = useState(false);
  const request = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  const writing=useRef(false);
  const isCurrent = useCallback(() => mounted.current && current(), [current]);

  const load = useCallback(async () => {
    if (!isCurrent()) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const valid = () => !controller.signal.aborted && isCurrent();
    setLoading(true); setLoaded(false); setError(null); setSelectedInvoiceIds(new Set());
    try {
      const [results, provider] = await Promise.all([
        Promise.all(kinds.map(async kind => {
          if (detailId && detailKind === kind) {
            const result = await moduleShellApi.tradeflowkit.revenueRecord(kind, detailId, controller.signal);
            return { kind, items: [result.item], related: result.related, nextCursor: null };
          }
          const page = pages[kind];
          const result = await moduleShellApi.tradeflowkit.revenuePage(kind, { q: page.q, cursor: page.cursors[page.cursors.length - 1], limit: 25 }, controller.signal);
          return { kind, ...result };
        })),
        moduleShellApi.tradeflowkit.paymentProvider(),
      ]);
      if (!valid()) return;
      const next = { ...empty };
      const references: TradeFlowKitRevenueRelated = { customers: [], jobs: [], invoicedQuoteIds: [] };
      const cursors: Partial<Record<TradeFlowKitRevenueKind, string | null>> = {};
      for (const result of results) {
        Object.assign(next, { [result.kind]: result.items });
        references.customers.push(...result.related.customers);
        references.jobs.push(...result.related.jobs);
        references.invoicedQuoteIds.push(...result.related.invoicedQuoteIds);
        cursors[result.kind] = result.nextCursor;
      }
      setData(next);
      setRelated(references); setNextCursors(cursors); setLoaded(true);
      setPaymentProvider(provider);
    } catch (err: any) {
      if (!valid()) return;
      setData(empty); setRelated(emptyRelated); setPaymentProvider(null);
      setError(err?.status === 404 ? 'This revenue record is unavailable in the current workspace. It may be archived or no longer accessible.'
        : err?.status === 401 || err?.status === 403 ? 'Revenue records are not accessible with your current account and workspace.'
          : err?.error || err?.message || 'Unable to load revenue workflow');
    } finally { if (valid()) setLoading(false); }
  }, [isCurrent, pages, detailId, detailKind]);

  useEffect(() => {
    mounted.current = true; void load();
    return () => { mounted.current = false; request.current?.abort(); };
  }, [load, tenantKey]);

  const customerById = useMemo(() => new Map([...related.customers, ...data.customers].map(row => [row.id, row])), [data.customers, related.customers]);
  const jobById = useMemo(() => new Map([...related.jobs, ...data.jobs].map(row => [row.id, row])), [data.jobs, related.jobs]);
  const invoiceQuoteIds = useMemo(() => new Set(related.invoicedQuoteIds), [related.invoicedQuoteIds]);
  const deepQuoteId = detailKind === 'quotes' ? detailId : undefined;
  const deepInvoiceId = detailKind === 'invoices' ? detailId : undefined;
  const customerRecords = data.customers;
  const quoteRecords = data.quotes;
  const invoiceRecords = data.invoices;

  useEffect(() => {
    if (view === 'invoices' || view === 'payments') setDocumentKind('invoice');
    if (view === 'quotes') setDocumentKind('quote');
  }, [intent, view]);

  async function run(operation: () => Promise<unknown>) {
    if (!canWrite || !isCurrent() || pending || writing.current) return;
    writing.current=true;
    const activeRead = request.current;
    setPending(true); setError(null);
    try { await operation(); if (isCurrent() && request.current === activeRead) await load(); }
    catch (err: any) { if (isCurrent()) setError(err?.error || err?.message || 'Revenue workflow action failed'); }
    finally { writing.current=false;if (isCurrent()) setPending(false); }
  }

  async function createPublicLink(documentType: 'quotes' | 'invoices' | 'customers', id: string) {
    await run(async () => {
      const result = await moduleShellApi.tradeflowkit.publicLink(documentType, id);
      setPublicLink(result.path);
    });
  }

  function createCustomer(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      const created = await moduleShellApi.tradeflowkit.createCustomer({ directoryOrganizationId: sharedCustomerId || undefined, name: customerName, email: customerEmail || undefined });
      setCustomerName(''); setCustomerEmail(''); setSharedCustomerId(''); setCustomerId(created.id); setJobId('');
    });
  }

  async function selectCustomerImport(file?: File) {
    setCustomerImportRows([]);
    setCustomerImportName('');
    setCustomerImportKey('');
    setCustomerImportError(null);
    setCustomerImportResult(null);
    if (!file) return;
    if (!file.name.toLocaleLowerCase('en-US').endsWith('.csv')) {
      setCustomerImportError('Select a .csv file.');
      return;
    }
    if (file.size > 256 * 1024) {
      setCustomerImportError('Customer CSV files are limited to 256 KB.');
      return;
    }
    try {
      const rows = parseCustomerCsv(await file.text());
      setCustomerImportRows(rows);
      setCustomerImportName(file.name);
      setCustomerImportKey(`customer-import:${crypto.randomUUID()}`);
    } catch (nextError) {
      setCustomerImportError(nextError instanceof Error ? nextError.message : 'Unable to parse the CSV.');
    }
  }

  function importCustomers(event: FormEvent) {
    event.preventDefault();
    if (customerImportRows.length === 0 || !customerImportKey) return;
    void run(async () => {
      const result = await moduleShellApi.tradeflowkit.importCustomers(customerImportRows, customerImportKey);
      setCustomerImportResult(result);
      setCustomerImportRows([]);
      setCustomerImportName('');
      setCustomerImportKey('');
    });
  }

  async function selectJobImport(file?: File) {
    setJobImportRows([]); setJobImportName(''); setJobImportKey(''); setJobImportError(null); setJobImportResult(null);
    if (!file) return;
    if (!file.name.toLocaleLowerCase('en-US').endsWith('.csv')) { setJobImportError('Select a .csv file.'); return; }
    if (file.size > 256 * 1024) { setJobImportError('Job CSV files are limited to 256 KB.'); return; }
    try {
      const rows = parseJobCsv(await file.text());
      setJobImportRows(rows); setJobImportName(file.name); setJobImportKey(`job-import:${crypto.randomUUID()}`);
    } catch (nextError) {
      setJobImportError(nextError instanceof Error ? nextError.message : 'Unable to parse the CSV.');
    }
  }

  function importJobs(event: FormEvent) {
    event.preventDefault();
    if (jobImportRows.length === 0 || !jobImportKey) return;
    void run(async () => {
      const result = await moduleShellApi.tradeflowkit.importJobs(jobImportRows, jobImportKey);
      setJobImportResult(result); setJobImportRows([]); setJobImportName(''); setJobImportKey('');
    });
  }

  async function selectInvoiceImport(file?: File) {
    setInvoiceImportRows([]); setInvoiceImportName(''); setInvoiceImportKey(''); setInvoiceImportError(null); setInvoiceImportResult(null);
    if (!file) return;
    if (!file.name.toLocaleLowerCase('en-US').endsWith('.csv')) { setInvoiceImportError('Select a .csv file.'); return; }
    if (file.size > 256 * 1024) { setInvoiceImportError('Invoice CSV files are limited to 256 KB.'); return; }
    try {
      const rows = parseInvoiceCsv(await file.text());
      setInvoiceImportRows(rows); setInvoiceImportName(file.name); setInvoiceImportKey(`invoice-import:${crypto.randomUUID()}`);
    } catch (nextError) {
      setInvoiceImportError(nextError instanceof Error ? nextError.message : 'Unable to parse the CSV.');
    }
  }

  function importInvoices(event: FormEvent) {
    event.preventDefault();
    if (invoiceImportRows.length === 0 || !invoiceImportKey) return;
    void run(async () => {
      const result = await moduleShellApi.tradeflowkit.importInvoices(invoiceImportRows, invoiceImportKey);
      setInvoiceImportResult(result); setInvoiceImportRows([]); setInvoiceImportName(''); setInvoiceImportKey('');
    });
  }

  function createJob(event: FormEvent) {
    event.preventDefault();
    if (!customerId || !customerReady) return;
    void run(async () => {
      const created = await moduleShellApi.tradeflowkit.createJob({ customerId, title: jobTitle });
      setJobTitle(''); setJobId(created.id);
    });
  }

  function createDocument(event: FormEvent) {
    event.preventDefault();
    const unitPriceCents = Math.round(Number(unitPrice) * 100);
    const taxRateBps = Math.round(Number(taxRate) * 100);
    if (!customerId || !customerReady || !jobReady || !Number.isFinite(unitPriceCents) || !Number.isFinite(taxRateBps)) return;
    void run(async () => {
      const document = {
        customerId, jobId: jobId || undefined, taxRateBps, notes: documentNotes || undefined,
        lineItems: [{ description: lineDescription, quantity: Number(quantity), unitPriceCents }],
      };
      if (documentKind === 'quote') await moduleShellApi.tradeflowkit.createQuote(document);
      else await moduleShellApi.tradeflowkit.createInvoice({ ...document, dueDate: dueDate || undefined });
      setLineDescription(''); setQuantity('1'); setUnitPrice('0.00'); setDocumentNotes(''); setDueDate('');
    });
  }

  function toggleInvoice(id: string) {
    setSelectedInvoiceIds(current => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else if (next.size < 25) next.add(id);
      return next;
    });
  }

  function recordSelectedPayments() {
    const invoices = data.invoices.filter(invoice => selectedInvoiceIds.has(invoice.id));
    const records = invoices.map(invoice => ({ id: invoice.id, expectedVersion: invoice.version }));
    if (records.length === 0) return;
    const total = invoices.reduce((sum, invoice) => sum + invoice.balanceCents, 0);
    if (!window.confirm(`Record ${money(total)} in full offline payments across ${records.length} invoice${records.length === 1 ? '' : 's'}? The batch is all-or-nothing.`)) return;
    void run(() => moduleShellApi.tradeflowkit.bulkMarkInvoicesPaid(records, {
      method: bulkPaymentMethod,
      reference: bulkPaymentReference || undefined,
    }, `invoice-bulk-payment:${crypto.randomUUID()}`));
  }

  function connectPaymentProvider() {
    void run(async () => {
      const result = await moduleShellApi.tradeflowkit.authorizePaymentProvider();
      if (!result.authorizeUrl.startsWith('https://connect.stripe.com/')) throw new Error('Stripe authorization URL was not accepted.');
      if (isCurrent()) window.location.assign(result.authorizeUrl);
    });
  }

  function disconnectPaymentProvider() {
    if (!window.confirm('Disconnect this organization’s Stripe account? Existing payment history remains, but new checkout links will stop.')) return;
    void run(() => moduleShellApi.tradeflowkit.disconnectPaymentProvider());
  }

  const panel: React.CSSProperties = { border: `1px solid ${c.border}`, borderRadius: 10, background: c.panel, padding: 16 };
  const input: React.CSSProperties = { width: '100%', boxSizing: 'border-box', border: `1px solid ${c.border}`, borderRadius: 7, padding: '9px 10px', background: c.soft, color: c.ink };
  const button = (tone = c.primary): React.CSSProperties => ({ border: 0, borderRadius: 7, padding: '9px 12px', background: tone, color: '#fff', fontWeight: 800, cursor: pending ? 'wait' : 'pointer', opacity: pending ? .6 : 1 });

  return (
    <section id="tradeflowkit-revenue-flow" data-testid="tradeflowkit-revenue-flow" data-view={view} data-intent={intent} data-record-id={recordId || undefined} style={panel} tabIndex={-1}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
        <div><div style={{ color: c.primary, fontSize: 11, fontWeight: 900, textTransform: 'uppercase', letterSpacing: 1 }}>Native revenue workflow</div><h2 style={{ margin: '4px 0 0', color: c.ink, fontSize: 20 }}>Customer → job → quote → invoice → payment</h2><p style={{ color: c.muted, margin: '6px 0 0', fontSize: 13 }}>Customer payments stay distinct from OperatorOS subscription billing.</p></div>
        {loaded && <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}><Stat Icon={Users} label="Customers on page" value={data.customers.length} /><Stat Icon={FileText} label="Quotes on page" value={data.quotes.length} /><Stat Icon={Receipt} label="Invoices on page" value={data.invoices.length} /></div>}
      </div>

      <div aria-label="Revenue record pages" style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginTop: 12 }}>
        {(['customers', 'quotes', 'invoices'] as const).filter(kind => !detailId || detailKind !== kind).map(kind => <RevenuePageControls
          key={kind} kind={kind} page={pages[kind]} nextCursor={nextCursors[kind]} disabled={loading || pending}
          onChange={page => {
            if (pending) return;
            request.current?.abort(); setLoading(true); setLoaded(false); setSelectedInvoiceIds(new Set());
            setPages(previous => ({ ...previous, [kind]: page }));
          }} />)}
      </div>
      {error && <div role="alert" style={{ marginTop: 12, padding: 10, borderRadius: 7, color: c.red, background: 'rgba(251,113,133,.10)', border: `1px solid ${c.red}55`, display: 'flex', gap: 8 }}><AlertTriangle size={16} />{error}</div>}
      {publicLink && <div role="status" data-testid="tradeflowkit-public-link" style={{ marginTop: 12, padding: 10, borderRadius: 7, color: c.ink, background: c.soft, border: `1px solid ${c.border}`, display: 'flex', gap: 8, justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap' }}><span>This newly issued secure link replaces any older link for this record. Share it only with the intended customer.</span><a href={publicLink} target="_blank" rel="noopener noreferrer" style={{ color: c.blue, fontWeight: 800 }}>Open public view</a></div>}
      {canManage && paymentProvider && <div data-testid="tradeflowkit-payment-provider" style={{ ...panel, marginTop: 12, padding: 12, display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
              <div><strong style={{ color: c.ink }}>Business payments · Stripe Connect</strong><div style={{ color: c.muted, fontSize: 12, marginTop: 3 }}>{paymentProvider.ready ? `Ready for ${paymentProvider.mode} payments` : paymentProvider.account ? `Connected account needs attention: charges ${paymentProvider.account.chargesEnabled ? 'enabled' : 'restricted'}.` : paymentProvider.reason || 'Connect an organization-owned Stripe account to create customer checkout links.'}</div></div>
        <div style={{ display: 'flex', gap: 7 }}>{paymentProvider.account?.status !== 'disconnected' && paymentProvider.account ? <button type="button" disabled={pending} onClick={disconnectPaymentProvider} style={button(c.red)}>Disconnect</button> : <button type="button" disabled={pending || !paymentProvider.configured} onClick={connectPaymentProvider} style={button(c.blue)}>Connect Stripe</button>}</div>
      </div>}
      {loading ? <div role="status" style={{ color: c.muted, padding: '18px 0' }}>Loading revenue records.</div> : !loaded ? <button type="button" onClick={() => void load()}>Retry revenue records</button> : (
        <>
          {canWrite ? <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, marginTop: 16 }}>
            <form data-testid="tradeflowkit-customer-create" onSubmit={createCustomer} style={{ ...panel, flex: '1 1 220px', display: 'grid', gap: 8 }}><strong style={{ color: c.ink }}>1. Customer</strong><SharedCustomerPicker moduleSlug="tradeflowkit" value={sharedCustomerId} onSelect={row => { setSharedCustomerId(row?.id ?? ''); setCustomerName(row?.name ?? ''); setCustomerEmail(row?.email ?? ''); }} /><input aria-label="Customer name" readOnly={Boolean(sharedCustomerId)} required maxLength={160} placeholder="Customer name" value={customerName} onChange={(e) => setCustomerName(e.target.value)} style={input} /><input aria-label="Customer email" readOnly={Boolean(sharedCustomerId)} type="email" placeholder="Email (optional)" value={customerEmail} onChange={(e) => setCustomerEmail(e.target.value)} style={input} /><button disabled={pending || customerName.trim().length < 2} style={button()}><Plus size={14} /> {sharedCustomerId ? 'Use shared customer' : 'Add customer'}</button></form>
            <form onSubmit={importCustomers} data-testid="tradeflowkit-customer-import" style={{ ...panel, flex: '1 1 240px', display: 'grid', gap: 8 }}>
              <strong style={{ color: c.ink }}>Import customers</strong>
              <span style={{ color: c.muted, fontSize: 12 }}>CSV columns: name, email, phone, address, notes. Maximum 100 rows and 256 KB.</span>
              <label style={{ ...input, position: 'relative', overflow: 'hidden', display: 'flex', gap: 7, alignItems: 'center', cursor: 'pointer' }}><FileUp size={15} /><span>{customerImportName || 'Choose CSV'}</span><input aria-label="Customer CSV file" type="file" accept=".csv,text/csv" onChange={(event) => void selectCustomerImport(event.target.files?.[0])} style={{ position: 'absolute', inset: 0, opacity: 0, cursor: 'pointer' }} /></label>
              {customerImportRows.length > 0 && <span style={{ color: c.primary, fontSize: 12, fontWeight: 800 }}>{customerImportRows.length} rows checked and ready to import.</span>}
              {customerImportError && <span role="alert" style={{ color: c.red, fontSize: 12 }}>{customerImportError}</span>}
              {customerImportResult && <div data-testid="tradeflowkit-customer-import-result" style={{ color: c.ink, fontSize: 12 }}>
                <div>Imported {customerImportResult.imported}; skipped {customerImportResult.skipped}; errors {customerImportResult.errors.length}.</div>
                {customerImportResult.errors.slice(0, 3).map(importError => <div key={`${importError.row}:${importError.code}`}>Row {importError.row}: {importError.code}{importError.field ? ` (${importError.field})` : ''}</div>)}
                {customerImportResult.errors.length > 3 && <div>{customerImportResult.errors.length - 3} more validation errors.</div>}
              </div>}
              <button disabled={pending || customerImportRows.length === 0} style={button(c.blue)}><FileUp size={14} /> Import checked customers</button>
            </form>
            <form onSubmit={importJobs} data-testid="tradeflowkit-job-import" style={{ ...panel, flex: '1 1 260px', display: 'grid', gap: 8 }}>
              <strong style={{ color: c.ink }}>Import jobs</strong>
              <span style={{ color: c.muted, fontSize: 12 }}>CSV columns: customerName, title, description, status, priority, scheduledStart, scheduledEnd, internalNotes. Active customer names must match exactly.</span>
              <label style={{ ...input, position: 'relative', overflow: 'hidden', display: 'flex', gap: 7, alignItems: 'center', cursor: 'pointer' }}><FileUp size={15} /><span>{jobImportName || 'Choose job CSV'}</span><input aria-label="Job CSV file" type="file" accept=".csv,text/csv" onChange={(event) => void selectJobImport(event.target.files?.[0])} style={{ position: 'absolute', inset: 0, opacity: 0, cursor: 'pointer' }} /></label>
              {jobImportRows.length > 0 && <span style={{ color: c.primary, fontSize: 12, fontWeight: 800 }}>{jobImportRows.length} jobs checked and ready to import.</span>}
              {jobImportError && <span role="alert" style={{ color: c.red, fontSize: 12 }}>{jobImportError}</span>}
              {jobImportResult && <div data-testid="tradeflowkit-job-import-result" style={{ color: c.ink, fontSize: 12 }}>
                <div>Imported {jobImportResult.imported}; skipped {jobImportResult.skipped}; errors {jobImportResult.errors.length}.</div>
                {jobImportResult.errors.slice(0, 3).map(importError => <div key={`${importError.row}:${importError.code}:${importError.field || ''}`}>Row {importError.row}: {importError.code}{importError.field ? ` (${importError.field})` : ''}</div>)}
              </div>}
              <button disabled={pending || jobImportRows.length === 0} style={button(c.blue)}><FileUp size={14} /> Import checked jobs</button>
            </form>
            <form data-testid="tradeflowkit-job-create" onSubmit={createJob} style={{ ...panel, flex: '1 1 220px', display: 'grid', gap: 8 }}><strong style={{ color: c.ink }}>2. Job</strong><TradeFlowKitRecordPicker kind="customers" label="Job customer" value={customerId} onChange={id => { setCustomerId(id); setJobId(''); }} current={isCurrent} disabled={pending} /><input aria-label="Job title" required maxLength={200} placeholder="Job title" value={jobTitle} onChange={(e) => setJobTitle(e.target.value)} style={input} /><button disabled={pending || !customerId || !customerReady || jobTitle.trim().length < 2} style={button(c.blue)}><Plus size={14} /> Add job</button></form>
            <form onSubmit={importInvoices} data-testid="tradeflowkit-invoice-import" style={{ ...panel, flex: '1 1 280px', display: 'grid', gap: 8 }}>
              <strong style={{ color: c.ink }}>Import invoices</strong>
              <span style={{ color: c.muted, fontSize: 12 }}>CSV columns: invoiceRef, customerName, status, dueDate, taxRate, discount, notes, itemDescription, itemQty, itemUnitPrice. Repeat invoiceRef for multiple lines. Imports cannot mark an invoice paid; payments must be recorded in its payment history.</span>
              <label style={{ ...input, position: 'relative', overflow: 'hidden', display: 'flex', gap: 7, alignItems: 'center', cursor: 'pointer' }}><FileUp size={15} /><span>{invoiceImportName || 'Choose invoice CSV'}</span><input aria-label="Invoice CSV file" type="file" accept=".csv,text/csv" onChange={(event) => void selectInvoiceImport(event.target.files?.[0])} style={{ position: 'absolute', inset: 0, opacity: 0, cursor: 'pointer' }} /></label>
              {invoiceImportRows.length > 0 && <span style={{ color: c.primary, fontSize: 12, fontWeight: 800 }}>{invoiceImportRows.length} invoices checked and ready to import.</span>}
              {invoiceImportError && <span role="alert" style={{ color: c.red, fontSize: 12 }}>{invoiceImportError}</span>}
              {invoiceImportResult && <div data-testid="tradeflowkit-invoice-import-result" style={{ color: c.ink, fontSize: 12 }}>
                <div>Imported {invoiceImportResult.imported}; skipped {invoiceImportResult.skipped}; errors {invoiceImportResult.errors.length}.</div>
                {invoiceImportResult.errors.slice(0, 3).map(importError => <div key={`${importError.row}:${importError.code}:${importError.field || ''}`}>Row {importError.row}: {importError.code}{importError.field ? ` (${importError.field})` : ''}</div>)}
              </div>}
              <button disabled={pending || invoiceImportRows.length === 0} style={button(c.gold)}><FileUp size={14} /> Import checked invoices</button>
            </form>
            <form onSubmit={createDocument} data-testid="tradeflowkit-document-create-form" style={{ ...panel, flex: '2 1 340px', display: 'grid', gap: 8 }}>
              <strong style={{ color: c.ink }}>{documentKind === 'quote' ? 'Prepare a quote' : 'Prepare an invoice'}</strong>
              {routeSeed&&<p role="status">{customerReady&&jobReady?'Linked customer and job are checked. Review pricing to prepare the draft.':'Checking the exact customer and job from the lead handoff.'}</p>}
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'start' }}>
                <label style={{ display: 'grid', gap: 5, flex: '0 1 144px', minWidth: 120 }}>
                  Document type
                  <select aria-label="Document type" value={documentKind} disabled={view === 'quotes' || view === 'invoices'} onChange={(e) => setDocumentKind(e.target.value as 'quote' | 'invoice')} style={input}><option value="quote">Quote</option><option value="invoice">Direct invoice</option></select>
                </label>
                <TradeFlowKitRecordPicker kind="customers" label="Document customer" value={customerId} onChange={id => { setCustomerId(id); setJobId(''); }} current={isCurrent} tenantKey={tenantKey} disabled={pending} onValidityChange={setCustomerReady} />
                <TradeFlowKitRecordPicker kind="jobs" label="Linked job" value={jobId} customerId={customerId} onChange={setJobId} current={isCurrent} tenantKey={tenantKey} disabled={pending} onValidityChange={setJobReady} />
              </div>
              <input aria-label="Line-item description" required maxLength={500} placeholder="Line-item description" value={lineDescription} onChange={(e) => setLineDescription(e.target.value)} style={input} />
              <div style={{ display: 'grid', gap: 8, gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 132px), 1fr))', alignItems: 'start' }}>
                <label style={{ display: 'grid', gap: 5 }}>Quantity<input aria-label="Quantity" type="number" min="1" max="10000" step="1" value={quantity} onChange={(e) => setQuantity(e.target.value)} style={input} /></label>
                <label style={{ display: 'grid', gap: 5 }}>Unit price ($)<input aria-label="Unit price dollars" type="number" min="0" step="0.01" value={unitPrice} onChange={(e) => setUnitPrice(e.target.value)} style={input} /></label>
                <label style={{ display: 'grid', gap: 5 }}>Tax (%)<input aria-label="Tax percent" type="number" min="0" max="100" step="0.01" value={taxRate} onChange={(e) => setTaxRate(e.target.value)} style={input} /></label>
                {documentKind === 'invoice' && <label style={{ display: 'grid', gap: 5 }}>Due date<input aria-label="Invoice due date" type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} style={input} /></label>}
              </div>
              <CoreSuiteSection title="Notes (optional)"><input aria-label="Document notes" maxLength={4000} placeholder="Notes (optional)" value={documentNotes} onChange={(e) => setDocumentNotes(e.target.value)} style={input} /></CoreSuiteSection>
              <button disabled={pending || !customerId || !customerReady || !jobReady || !lineDescription.trim()} style={button(c.gold)}><Plus size={14} /> Create {documentKind}</button>
            </form>
          </div> : <div data-testid="tradeflowkit-revenue-readonly" style={{ color: c.muted, background: c.soft, borderRadius: 8, padding: 12, marginTop: 16 }}>Your access is read-only. Creating or changing revenue records requires contributor access.</div>}

          <div data-testid="tradeflowkit-customer-records" style={{ display: 'grid', gap: 10, marginTop: 16 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'end', flexWrap: 'wrap' }}>
              <div><strong style={{ color: c.ink }}>Customer records</strong><div style={{ color: c.muted, fontSize: 12, marginTop: 3 }}>Edit the shared business profile here. Archiving is blocked while active jobs or revenue documents remain.</div></div>
              <span style={{ color: c.muted, fontSize: 12 }}>{data.customers.length} active on this page</span>
            </div>
            {data.customers.length === 0
              ? <div style={{ color: c.muted, textAlign: 'center', padding: 18, background: c.soft, borderRadius: 8 }}>No matching active customers.</div>
              : customerRecords.map(customer => <CustomerRow key={customer.id} customer={customer} selected={customer.id === customerId} pending={pending} canManage={canWrite} run={run} onSelect={() => { setCustomerId(customer.id); setJobId(''); }} routePrefix={routePrefix} onPublicLink={() => void createPublicLink('customers', customer.id)} />)}
          </div>

          <div style={{ display: 'grid', gap: 10, marginTop: 16 }}>
            {(quoteRecords.length > 0 || invoiceRecords.length > 0) && <div data-testid="tradeflowkit-status-action-guidance" style={{ color: c.muted, background: c.soft, border: `1px solid ${c.border}`, borderRadius: 8, padding: 10, fontSize: 12 }}>
              Status actions only update your organization&apos;s revenue record. They do not email or deliver a document, and they do not independently prove what a customer did. Create a secure link separately and record customer decisions only after your team confirms them.
            </div>}
            {canManage && data.invoices.some(invoice => ['sent', 'processing'].includes(invoice.status) && invoice.balanceCents > 0) && <section data-testid="tradeflowkit-invoice-bulk-payment" aria-label="Invoice batch payment" style={{ border: '1px solid rgba(56,189,248,.28)', borderRadius: 8, background: 'rgba(56,189,248,.08)', padding: 10, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <div style={{ flex: '1 1 220px', display: 'grid', color: c.ink }}><strong>{selectedInvoiceIds.size} payable invoices selected</strong><span style={{ color: c.muted, fontSize: 11 }}>Records the exact current balance as first-class offline payment history. Maximum 25.</span></div>
              <select aria-label="Bulk payment method" value={bulkPaymentMethod} onChange={event => setBulkPaymentMethod(event.target.value)} style={{ ...input, flex: '0 1 150px' }}><option value="other">Other</option><option value="cash">Cash</option><option value="check">Check</option><option value="card_external">External card</option><option value="bank_transfer">Bank transfer</option></select>
              <input aria-label="Bulk payment reference" value={bulkPaymentReference} onChange={event => setBulkPaymentReference(event.target.value)} maxLength={200} placeholder="Reference (optional)" style={{ ...input, flex: '1 1 180px' }} />
              <button type="button" disabled={pending || selectedInvoiceIds.size === 0} onClick={recordSelectedPayments} style={button(c.blue)}>Record selected balances</button>
              {selectedInvoiceIds.size > 0 && <button type="button" disabled={pending} onClick={() => setSelectedInvoiceIds(new Set())} style={button(c.muted)}>Clear</button>}
            </section>}
            {data.quotes.length === 0 && data.invoices.length === 0 ? <div style={{ color: c.muted, textAlign: 'center', padding: 18, background: c.soft, borderRadius: 8 }}>No matching active quotes or invoices on these pages.</div> : null}
            {quoteRecords.map((quote) => <QuoteRow key={quote.id} tenantKey={tenantKey} quote={quote} customer={customerById.get(quote.customerId)} job={quote.jobId ? jobById.get(quote.jobId) : undefined} current={isCurrent} hasInvoice={invoiceQuoteIds.has(quote.id)} selected={quote.id === deepQuoteId} pending={pending} canManage={canWrite} run={run} routePrefix={routePrefix} onPublicLink={() => void createPublicLink('quotes', quote.id)} />)}
            {invoiceRecords.map((invoice) => <InvoiceRow key={invoice.id} invoice={invoice} customer={customerById.get(invoice.customerId)} job={invoice.jobId ? jobById.get(invoice.jobId) : undefined} current={isCurrent} selected={invoice.id === deepInvoiceId} batchSelected={selectedInvoiceIds.has(invoice.id)} batchSelectionFull={selectedInvoiceIds.size >= 25} pending={pending} canManage={canWrite} run={run} onToggleBatch={() => toggleInvoice(invoice.id)} routePrefix={routePrefix} onPublicLink={() => void createPublicLink('invoices', invoice.id)} />)}
          </div>
        </>
      )}
    </section>
  );
}

function RevenuePageControls({ kind, page, nextCursor, disabled, onChange }: {
  kind: TradeFlowKitRevenueKind; page: PageState; nextCursor?: string | null; disabled: boolean; onChange: (page: PageState) => void;
}) {
  const [search, setSearch] = useState(page.q);
  return <form aria-label={`Browse ${kind}`} onSubmit={event => { event.preventDefault(); if (!disabled) onChange({ q: search.trim(), cursors: [undefined] }); }}
    style={{ display: 'grid', gap: 6, flex: '1 1 220px', color: c.ink }}>
    <label>Search {kind}<input aria-label={`Search ${kind}`} type="search" maxLength={160} disabled={disabled} value={search} onChange={event => setSearch(event.target.value)} /></label>
    <div style={{ display: 'flex', gap: 6 }}>
      <button disabled={disabled}>Search {kind}</button>
      <button type="button" disabled={disabled || page.cursors.length === 1} onClick={() => onChange({ ...page, cursors: page.cursors.slice(0, -1) })}>Previous {kind}</button>
      <button type="button" disabled={disabled || !nextCursor} onClick={() => { if (nextCursor) onChange({ ...page, cursors: [...page.cursors, nextCursor] }); }}>More {kind}</button>
    </div>
    <span>Page {page.cursors.length}. Up to 25 active records, newest created first.</span>
  </form>;
}

function CustomerRow({ customer, selected, pending, canManage, run, onSelect, routePrefix, onPublicLink }: {
  customer: TradeFlowKitCustomer; selected: boolean; pending: boolean; canManage: boolean;
  run: (fn: () => Promise<unknown>) => Promise<void>; onSelect: () => void; routePrefix: string; onPublicLink: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(customer.name);
  const [email, setEmail] = useState(customer.email ?? '');
  const [phone, setPhone] = useState(customer.phone ?? '');
  const [address, setAddress] = useState(customer.address ?? '');
  const [notes, setNotes] = useState(customer.notes ?? '');

  useEffect(() => {
    setName(customer.name);
    setEmail(customer.email ?? '');
    setPhone(customer.phone ?? '');
    setAddress(customer.address ?? '');
    setNotes(customer.notes ?? '');
  }, [customer]);

  const inputStyle: React.CSSProperties = { width: '100%', boxSizing: 'border-box', border: `1px solid ${c.border}`, borderRadius: 7, padding: '8px 9px', background: c.soft, color: c.ink };
  const frame: React.CSSProperties = { border: `1px solid ${selected ? c.primary : c.border}`, borderRadius: 8, padding: 12, background: selected ? 'hsl(25 95% 95%)' : c.panel, boxShadow: selected ? `inset 3px 0 ${c.primary}` : 'none' };

  if (editing && canManage) {
    return <form data-testid={`tradeflowkit-customer-editor-${customer.id}`} style={{ ...frame, display: 'grid', gap: 8 }} onSubmit={event => {
      event.preventDefault();
      void run(async () => {
        await moduleShellApi.tradeflowkit.updateCustomer(customer.id, {
          expectedVersion: customer.version,
          name,
          email: email || undefined,
          phone: phone || undefined,
          address: address || undefined,
          notes: notes || undefined,
        });
        setEditing(false);
      });
    }}>
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(180px,2fr) minmax(180px,1.5fr) minmax(140px,1fr)', gap: 8 }}>
        <input aria-label="Customer name" required minLength={2} maxLength={160} value={name} onChange={event => setName(event.target.value)} style={inputStyle} />
        <input aria-label="Customer email" type="email" maxLength={320} value={email} onChange={event => setEmail(event.target.value)} placeholder="Email" style={inputStyle} />
        <input aria-label="Customer phone" maxLength={40} value={phone} onChange={event => setPhone(event.target.value)} placeholder="Phone" style={inputStyle} />
      </div>
      <input aria-label="Customer address" maxLength={500} value={address} onChange={event => setAddress(event.target.value)} placeholder="Address" style={inputStyle} />
      <textarea aria-label="Customer notes" maxLength={4000} value={notes} onChange={event => setNotes(event.target.value)} placeholder="Internal notes" rows={2} style={{ ...inputStyle, resize: 'vertical' }} />
      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
        <Action disabled={pending} label="Cancel" Icon={X} tone={c.muted} onClick={() => setEditing(false)} />
        <button disabled={pending || name.trim().length < 2} style={{ border: 0, borderRadius: 6, padding: '7px 10px', background: c.primary, color: '#fff', fontWeight: 800 }}>Save customer</button>
      </div>
    </form>;
  }

  return <article id={`tradeflowkit-customer-${customer.id}`} data-testid={`tradeflowkit-customer-${customer.id}`} style={{ ...frame, display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }} onClick={onSelect}>
    <div>
      <strong style={{ color: c.ink }}>{customer.name}</strong>
      <div style={{ color: c.muted, fontSize: 12, marginTop: 3 }}>{customer.email || 'No email'} · {customer.phone || 'No phone'}</div>
      {(customer.address || customer.notes) && <div style={{ color: c.muted, fontSize: 12, marginTop: 3 }}>{customer.address || customer.notes}</div>}
    </div>
    <div style={{ display: 'flex', gap: 7, alignItems: 'center', flexWrap: 'wrap' }}>
      <a href={`${routePrefix}/customers/${customer.id}`} onClick={event => event.stopPropagation()} style={{ color: c.blue, fontSize: 12 }}>Open customer</a>
      {canManage && !pending && <a href={`${routePrefix}/jobs?customer=${encodeURIComponent(customer.id)}`} onClick={event => event.stopPropagation()} style={{ color: c.blue, minHeight: 44, display: 'inline-flex', alignItems: 'center', fontWeight: 800 }}>New job</a>}
      {canManage && <Action disabled={pending} label="Create secure customer link" Icon={Link2} tone={c.blue} onClick={onPublicLink} />}
      {canManage && <Action disabled={pending} label="Edit" Icon={Pencil} tone={c.gold} onClick={() => { onSelect(); setEditing(true); }} />}
      {canManage && <Action disabled={pending} label="Archive" Icon={Archive} tone={c.red} onClick={() => {
        if (window.confirm('Archive this customer? Active jobs, quotes, or invoices must be archived first.')) void run(() => moduleShellApi.tradeflowkit.archiveCustomer(customer.id, customer.version));
      }} />}
    </div>
  </article>;
}

function QuoteRow({ tenantKey, quote, customer, job, current, hasInvoice, selected, pending, canManage, run, routePrefix, onPublicLink }: {
  tenantKey:string; quote: TradeFlowKitQuote; customer?: Pick<TradeFlowKitCustomer, 'id' | 'name'>; job?: Pick<TradeFlowKitJob, 'id' | 'customerId' | 'title'>;
  current: () => boolean; hasInvoice: boolean; selected: boolean;
  pending: boolean; canManage: boolean; run: (fn: () => Promise<unknown>) => Promise<void>; routePrefix: string; onPublicLink: () => void;
}) {
  const [editing, setEditing] = useState<TradeFlowKitQuote|null>(null);
  const [attempt,setAttempt]=useState<DocumentEditInput|null>(null);
  const submitting=useRef(false);
  if (editing && canManage) {
    const original=editing, unchanged=quote.version===original.version&&quote.status==='draft';
    async function recover(input:DocumentEditInput){
      const readback=await moduleShellApi.tradeflowkit.revenueRecord('quotes',original.id,undefined,tenantKey);
      if(!current()||getActiveTenantId()!==tenantKey)return false;
      return matchesQuoteRevision(readback.item,original,tenantKey,input);
    }
    return <DocumentEditor kind="quote" document={original} customer={customer} job={job} current={current} pending={pending}
      revisionChanged={!unchanged} unverifiedSave={!!attempt} onCheckSave={attempt?()=>run(async()=>{
        if(await recover(attempt)){setAttempt(null);setEditing(null);return;}
        throw Error('Exact original draft revision not confirmed. Keep this draft and inspect the current saved quote before deciding.');
      }):undefined}
      onCancel={()=>{setAttempt(null);setEditing(null);}} onSave={(input) => run(async () => {
      if(submitting.current||attempt||!unchanged||!current()||getActiveTenantId()!==tenantKey)return;
      submitting.current=true;setAttempt(input);
      try{
        const saved=await moduleShellApi.tradeflowkit.updateQuote(original.id,{...input,expectedVersion:original.version,expiresAt:input.documentDate});
        if(!current()||getActiveTenantId()!==tenantKey)return;
        if(!matchesQuoteRevision(saved,original,tenantKey,input))throw Error('Exact quote revision not confirmed.');
        setAttempt(null);setEditing(null);
      }catch{
        if(await recover(input)){setAttempt(null);setEditing(null);return;}
        throw Error('Draft revision not confirmed. Check the saved quote before repeating any changes.');
      }finally{submitting.current=false;}
    })} />;
  }
  const archivable = ['draft', 'declined', 'expired', 'void'].includes(quote.status) && !hasInvoice;
  return (
    <div data-testid={`tradeflowkit-quote-${quote.id}`} style={{ border: `1px solid ${selected ? c.primary : c.border}`, borderRadius: 8, padding: 12, background: selected ? 'hsl(25 95% 95%)' : c.panel, boxShadow: selected ? `inset 3px 0 ${c.primary}` : 'none', display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
      <div>
        <strong style={{ color: c.ink }}>Quote {quote.number ? `#${quote.number}` : ''} · {customer?.name ?? 'Customer'}</strong>
        <div style={{ color: c.muted, fontSize: 12, marginTop: 3 }}>{job?.title ?? 'Unlinked quote'} · {money(quote.totalCents)} · <b>{quote.status}</b></div>
      </div>
      <div style={{ display: 'flex', gap: 7, flexWrap: 'wrap', alignItems: 'center' }}>
        <a href={`${routePrefix}/quotes/${quote.id}`} style={{ color: c.blue, fontSize: 12 }}>Open quote</a>
        {canManage && <Action disabled={pending} label="Create secure quote link" Icon={Link2} tone={c.blue} onClick={onPublicLink} />}
        {canManage && quote.status === 'draft' && <><Action disabled={pending} label="Edit" Icon={Pencil} tone={c.gold} onClick={() => setEditing(quote)} /><Action disabled={pending} label="Mark as sent" onClick={() => {
          if (window.confirm('Mark this quote as sent? This only updates the shared status. It does not email or deliver the quote.')) void run(async()=>{const saved=await moduleShellApi.tradeflowkit.transitionQuote(quote.id,quote.version,'sent');if(!current()||saved.id!==quote.id||saved.version!==quote.version+1||saved.status!=='sent')throw Error('Exact quote status not confirmed. Reload.');});
        }} /></>}
        {canManage && quote.status === 'sent' && <><Action disabled={pending} label="Record customer acceptance" onClick={() => {
          if (window.confirm('Record that the customer accepted this quote? This does not contact the customer or independently prove acceptance. Record it only after your team confirms the decision.')) void run(async()=>{const saved=await moduleShellApi.tradeflowkit.transitionQuote(quote.id,quote.version,'accepted');if(!current()||saved.id!==quote.id||saved.version!==quote.version+1||saved.status!=='accepted')throw Error('Exact quote acceptance not confirmed. Reload.');});
        }} /><Action disabled={pending} label="Record customer decline" tone={c.red} onClick={() => {
          if (window.confirm('Record that the customer declined this quote? This does not contact the customer or independently prove a decline. Record it only after your team confirms the decision.')) void run(() => moduleShellApi.tradeflowkit.transitionQuote(quote.id, quote.version, 'declined'));
        }} /></>}
        {quote.jobId&&job&&<a href={`${routePrefix}/jobs/${encodeURIComponent(job.id)}`} style={{color:c.blue}}>Open linked job</a>}
        {canManage && quote.status === 'accepted' && !quote.jobId && !hasInvoice && <Action disabled={pending} label="Create linked job" Icon={BriefcaseBusiness} tone={c.primary} onClick={() => void run(async()=>{
          const saved=await moduleShellApi.tradeflowkit.quoteToJob(quote.id,quote.version);
          if(!current())return;
          const exact=await moduleShellApi.tradeflowkit.revenueRecord('quotes',quote.id,undefined,tenantKey);
          if(!current()||saved.customerId!==quote.customerId||exact.item.id!==quote.id||exact.item.customerId!==quote.customerId||exact.item.jobId!==saved.id||exact.item.status!=='accepted')throw Error('Exact linked job was not verified. Refresh this quote before retrying.');
        })} />}
        {canManage && quote.status === 'accepted' && !hasInvoice && <Action disabled={pending} label="Prepare draft invoice" tone={c.gold} onClick={()=>{
          if(!window.confirm(quote.jobId?'Prepare a draft invoice from this exact accepted quote? This does not send or charge the customer.':'Prepare a draft invoice without a linked job? If work is required, create the linked job first. This does not send or charge the customer.'))return;
          void run(async()=>{const saved=await moduleShellApi.tradeflowkit.invoiceQuote(quote.id,quote.version);if(!current())return;
           const exact=await moduleShellApi.tradeflowkit.revenueRecord('invoices',saved.id,undefined,tenantKey);
           if(!current()||saved.sourceQuoteId!==quote.id||saved.customerId!==quote.customerId||saved.jobId!==quote.jobId||exact.item.id!==saved.id||exact.item.sourceQuoteId!==quote.id||exact.item.customerId!==quote.customerId||exact.item.jobId!==quote.jobId)throw Error('Exact quote-derived invoice was not verified. Refresh before retrying.');
          });
        }} />}
        {canManage && archivable && <Action disabled={pending} label="Archive" Icon={Archive} tone={c.red} onClick={() => {
          if (window.confirm('Archive this quote? It will leave the active revenue workspace.')) void run(() => moduleShellApi.tradeflowkit.archiveQuote(quote.id, quote.version));
        }} />}
        {hasInvoice && <span style={{ color: 'var(--tfk-success)', fontWeight: 800, fontSize: 12 }}>Invoiced</span>}
      </div>
      {selected&&!hasInvoice&&job&&quote.status==='accepted'&&<TradeFlowKitExecutionHandoff key={'execution:'+quote.id+':'+quote.version} tenantKey={tenantKey} quote={quote} canWrite={canManage} pending={pending} current={current} routePrefix={routePrefix}/>}
      {selected&&!hasInvoice&&job&&<TradeFlowKitQuoteFollowup key={quote.id+':'+quote.version} tenantKey={tenantKey} quote={quote} current={current} canWrite={canManage} pending={pending} routePrefix={routePrefix}/>}
    </div>
  );
}

function InvoiceRow({ invoice, customer, job, current, selected, batchSelected, batchSelectionFull, pending, canManage, run, onToggleBatch, routePrefix, onPublicLink }: {
  invoice: TradeFlowKitInvoice; customer?: Pick<TradeFlowKitCustomer, 'id' | 'name'>; job?: Pick<TradeFlowKitJob, 'id' | 'customerId' | 'title'>;
  current: () => boolean; selected: boolean; batchSelected: boolean; batchSelectionFull: boolean;
  pending: boolean; canManage: boolean; run: (fn: () => Promise<unknown>) => Promise<void>; onToggleBatch: () => void; routePrefix: string; onPublicLink: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [unverifiedSave, setUnverifiedSave] = useState(false);
  if (editing && canManage) {
    return <DocumentEditor kind="invoice" document={invoice} customer={customer} job={job} current={current} pending={pending}
      unverifiedSave={unverifiedSave} onCancel={() => setEditing(false)} onSave={(input) => run(async () => {
        const tenantId = getActiveTenantId();
        const saved = await moduleShellApi.tradeflowkit.updateInvoice(invoice.id, {
          ...input, expectedVersion: invoice.version, dueDate: input.documentDate,
        });
        if (!current()) return;
        if (!matchesInvoiceSave(saved, invoice, tenantId, input)) {
          setUnverifiedSave(true);
          throw new Error('Open the saved invoice before trying to save these changes again.');
        }
        setEditing(false);
      })} />;
  }
  const fieldDraft=invoice.sourceId?.startsWith('tfk_field_closeout_invoice_v1:')===true&&invoice.status==='draft';
  const archivable = !fieldDraft&&['draft', 'void'].includes(invoice.status) && invoice.paidCents === 0;
  const payable = ['sent', 'processing'].includes(invoice.status) && invoice.balanceCents > 0;
  return (
    <div data-testid={`tradeflowkit-invoice-${invoice.id}`} style={{ border: `1px solid ${selected ? c.primary : c.border}`, borderRadius: 8, padding: 12, background: selected ? 'hsl(25 95% 95%)' : c.panel, boxShadow: selected ? `inset 3px 0 ${c.primary}` : 'none', display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
      <div style={{ display: 'flex', gap: 9, alignItems: 'flex-start' }}>
        {canManage && payable && <input type="checkbox" aria-label={`Select invoice ${invoice.number ?? invoice.id} for batch payment`} checked={batchSelected} disabled={pending || (!batchSelected && batchSelectionFull)} onChange={onToggleBatch} style={{ marginTop: 3, accentColor: c.primary }} />}
        <div>
        <strong style={{ color: c.ink }}>Invoice {invoice.number ? `#${invoice.number}` : ''} · {customer?.name ?? 'Customer'}</strong>
        <div style={{ color: c.muted, fontSize: 12, marginTop: 3 }}>{money(invoice.totalCents)} · balance {money(invoice.balanceCents)} · <b>{invoice.status}</b>{invoice.paymentReference ? ` · ${invoice.paymentReference}` : ''}</div>
        </div>
      </div>
      <div style={{ display: 'flex', gap: 7, flexWrap: 'wrap', alignItems: 'center' }}>
        <a href={`${routePrefix}/invoices/${invoice.id}`} style={{ color: c.blue, fontSize: 12 }}>Open invoice</a>
        {canManage && !fieldDraft&&<Action disabled={pending} label="Create secure invoice link" Icon={Link2} tone={c.blue} onClick={onPublicLink} />}
        {canManage && unverifiedSave && <span role="status">Save unverified. Reopen this invoice to check the saved version.</span>}
        {canManage && !unverifiedSave && invoice.status === 'draft' && <>{!fieldDraft&&<Action disabled={pending} label="Edit" Icon={Pencil} tone={c.gold} onClick={() => setEditing(true)} />}<Action disabled={pending} label="Mark invoice as sent" onClick={() => {
          if (window.confirm('Mark this invoice as sent? This only updates the shared status. It does not email or deliver the invoice.')) void run(() => moduleShellApi.tradeflowkit.transitionInvoice(invoice.id, invoice.version, 'sent'));
        }} /></>}
        {canManage && ['sent', 'processing'].includes(invoice.status) && <Action disabled={pending} label="Record payment" tone={c.primary} onClick={() => {
          const ref = window.prompt('Payment reference (optional)');
          if (ref === null) return;
          void run(() => moduleShellApi.tradeflowkit.payInvoice(invoice.id, invoice.version, 'other', ref || undefined));
        }} />}
        {canManage && payable && <Action disabled={pending} label="Stripe payment link" tone={c.blue} onClick={() => void run(async () => {
          const result = await moduleShellApi.tradeflowkit.createPaymentLink(invoice.id, invoice.version, `payment-link:${crypto.randomUUID()}`);
          if (!result.checkoutUrl?.startsWith('https://')) throw new Error(result.replay ? 'This request was already used. Create a new payment link.' : 'Stripe did not return a checkout URL.');
          if (current()) window.location.assign(result.checkoutUrl);
        })} />}
        {canManage && archivable && <Action disabled={pending} label="Archive" Icon={Archive} tone={c.red} onClick={() => {
          if (window.confirm('Archive this unpaid invoice? It will leave the active revenue workspace.')) void run(() => moduleShellApi.tradeflowkit.archiveInvoice(invoice.id, invoice.version));
        }} />}
        {invoice.status === 'paid' && <span style={{ color: 'var(--tfk-success)', fontWeight: 900 }}>Paid</span>}
      </div>
      {fieldDraft&&canManage&&selected&&<TradeFlowKitFieldDraftReview key={invoice.id+':'+invoice.version} tenantId={getActiveTenantId()??''} invoice={invoice} disabled={pending} onChanged={()=>void run(async()=>{})}/>}
    </div>
  );
}

type DocumentEditInput = {
  customerId: string; jobId?: string; lineItems: TradeFlowKitLineItem[];
  taxRateBps: number; discountCents: number; notes?: string; documentDate?: string;
};
function matchesInvoiceSave(
  saved: (TradeFlowKitInvoice & { tenantId?: string }) | null,
  original: TradeFlowKitInvoice, tenantId: string | null | undefined, input: DocumentEditInput,
) {
  const dueDate = input.documentDate ? new Date(input.documentDate).toISOString() : null;
  const subtotal = input.lineItems.reduce((sum, line) => sum + line.quantity * line.unitPriceCents, 0);
  const tax = Math.round(subtotal * input.taxRateBps / 10_000);
  const total = subtotal + tax - input.discountCents;
  return !!tenantId && saved?.tenantId === tenantId && saved.id === original.id && saved.version === original.version + 1 &&
    saved.status === 'draft' && saved.paidCents === 0 && saved.customerId === input.customerId &&
    saved.jobId === (input.jobId ?? null) && saved.dueDate === dueDate && saved.notes === (input.notes?.trim() || null) &&
    saved.taxRateBps === input.taxRateBps && saved.discountCents === input.discountCents &&
    saved.subtotalCents === subtotal && saved.taxCents === tax && saved.totalCents === total && saved.balanceCents === total &&
    Array.isArray(saved.lineItems) && saved.lineItems.length === input.lineItems.length && input.lineItems.every((line, index) => {
      const persisted = saved.lineItems[index];
      return persisted?.description === line.description && persisted.quantity === line.quantity && persisted.unitPriceCents === line.unitPriceCents;
    });
}

type EditableLineItem = { description: string; quantity: string; unitPrice: string };

function DocumentEditor({ kind, document, customer, job, current, pending, unverifiedSave = false, revisionChanged=false,onCheckSave,onCancel,onSave }: {
  kind: 'quote' | 'invoice'; document: TradeFlowKitQuote | TradeFlowKitInvoice;
  customer?: Pick<TradeFlowKitCustomer, 'id' | 'name'>; job?: Pick<TradeFlowKitJob, 'id' | 'customerId' | 'title'>;
  current: () => boolean; pending: boolean; unverifiedSave?: boolean;revisionChanged?:boolean;onCheckSave?:()=>Promise<void>;
  onCancel: () => void; onSave: (input: DocumentEditInput) => Promise<void>;
}) {
  const [customerId, setCustomerId] = useState(document.customerId);
  const [jobId, setJobId] = useState(document.jobId ?? '');
  const [customerReady, setCustomerReady] = useState(false);
  const [jobReady, setJobReady] = useState(!document.jobId);
  const [lineItems, setLineItems] = useState<EditableLineItem[]>(document.lineItems.map((item) => ({
    description: item.description,
    quantity: String(item.quantity),
    unitPrice: (item.unitPriceCents / 100).toFixed(2),
  })));
  const [taxRate, setTaxRate] = useState(String(document.taxRateBps / 100));
  const [discount, setDiscount] = useState((document.discountCents / 100).toFixed(2));
  const [notes, setNotes] = useState(document.notes ?? '');
  const rawDate = kind === 'quote' ? document.expiresAt : (document as TradeFlowKitInvoice).dueDate;
  const [documentDate, setDocumentDate] = useState(rawDate?.slice(0, 10) ?? '');
  const [reviewedBasis,setReviewedBasis]=useState('');
  const quoteTotals=kind==='quote'?quoteRevisionTotals(lineItems,taxRate,discount):null;
  const reviewBasis=JSON.stringify([customerId,jobId,lineItems,taxRate,discount,notes,documentDate]);
  const reviewed=reviewedBasis===reviewBasis;
  const inputStyle: React.CSSProperties = { width: '100%', boxSizing: 'border-box', border: `1px solid ${c.border}`, borderRadius: 7, padding: '8px 9px', background: c.soft, color: c.ink };
  const updateLine = (index: number, patch: Partial<EditableLineItem>) => setLineItems((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, ...patch } : item));
  const valid = customerReady && jobReady && !!customerId && lineItems.length > 0 && lineItems.every((item) =>
    item.description.trim().length > 0 && Number.isInteger(Number(item.quantity)) &&
    Number(item.quantity) >= 1 && Number(item.quantity) <= 10_000 &&
    Number.isFinite(Number(item.unitPrice)) && Number(item.unitPrice) >= 0
  ) && Number.isFinite(Number(taxRate)) && Number(taxRate) >= 0 && Number(taxRate) <= 100 &&
    Number.isFinite(Number(discount)) && Number(discount) >= 0;

  return (
    <form data-testid={`tradeflowkit-${kind}-editor`} onSubmit={(event) => {
      event.preventDefault();
      if (!valid || pending || unverifiedSave || revisionChanged || kind==='quote'&&(!quoteTotals||!reviewed)) return;
      void onSave({
        customerId, jobId: jobId || undefined,
        lineItems: quoteTotals?.lineItems??lineItems.map((item) => ({
          description: item.description.trim(),
          quantity: Number(item.quantity),
          unitPriceCents: Math.round(Number(item.unitPrice) * 100),
        })),
        taxRateBps: quoteTotals?.taxRateBps??Math.round(Number(taxRate) * 100),
        discountCents: quoteTotals?.discountCents??Math.round(Number(discount) * 100),
        notes: notes || undefined, documentDate: documentDate || undefined,
      });
    }} style={{ border: `1px solid ${c.gold}`, borderRadius: 8, padding: 12, background: 'rgba(251,191,36,.08)', display: 'grid', gap: 9 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
        <strong style={{ color: c.ink }}>Edit {kind}{document.number ? ` #${document.number}` : ''}</strong>
        <button type="button" aria-label="Cancel editing" disabled={pending} onClick={onCancel} style={{ border: 0, background: 'transparent', color: c.muted, cursor: 'pointer' }}><X size={18} /></button>
      </div>
      {revisionChanged&&<p role="alert">The original draft version changed. Reopen the current quote before editing it again.</p>}
      {unverifiedSave && <div role="alert" style={{ color: c.ink }}>
        <strong>Save could not be verified.</strong> Copy any changes you need to keep, then reopen the {kind} to check the saved version. {onCheckSave&&<button type="button" disabled={pending} onClick={()=>void onCheckSave()}>Check exact saved quote revision</button>}
      </div>}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <TradeFlowKitRecordPicker kind="customers" label="Document customer" value={customerId} onChange={id => { setCustomerId(id); setJobId(''); }} current={current} disabled={pending} onValidityChange={setCustomerReady} historicalLabel={customerId === document.customerId ? customer?.name : undefined} />
        <TradeFlowKitRecordPicker kind="jobs" label="Document job" value={jobId} customerId={customerId} onChange={setJobId} current={current} disabled={pending} onValidityChange={setJobReady} historicalLabel={jobId === document.jobId ? job?.title : undefined} />
        <input aria-label={kind === 'quote' ? 'Quote expiration date' : 'Invoice due date'} type="date" readOnly={pending} value={documentDate} onChange={(event) => setDocumentDate(event.target.value)} style={{ ...inputStyle, flex: '1 1 150px' }} />
      </div>
      {lineItems.map((item, index) => (
        <div key={index} style={{ display: 'flex', flexWrap: 'wrap', gap: 7 }}>
          <input aria-label={`Line ${index + 1} description`} required maxLength={500} readOnly={pending} value={item.description} onChange={(event) => updateLine(index, { description: event.target.value })} style={{ ...inputStyle, flex: '3 1 180px' }} />
          <input aria-label={`Line ${index + 1} quantity`} type="number" min="1" max="10000" step="1" readOnly={pending} value={item.quantity} onChange={(event) => updateLine(index, { quantity: event.target.value })} style={{ ...inputStyle, flex: '1 1 90px' }} />
          <input aria-label={`Line ${index + 1} unit price`} type="number" min="0" step="0.01" readOnly={pending} value={item.unitPrice} onChange={(event) => updateLine(index, { unitPrice: event.target.value })} style={{ ...inputStyle, flex: '1 1 120px' }} />
          <button type="button" aria-label={`Remove line ${index + 1}`} disabled={pending || lineItems.length === 1} onClick={() => setLineItems((current) => current.filter((_, itemIndex) => itemIndex !== index))} style={{ border: `1px solid ${c.border}`, borderRadius: 7, background: c.soft, color: c.red, opacity: lineItems.length === 1 ? .4 : 1 }}><Trash2 size={14} /></button>
        </div>
      ))}
      <button type="button" disabled={pending||lineItems.length>=50} onClick={() => setLineItems((current) => [...current, { description: '', quantity: '1', unitPrice: '0.00' }])} style={{ justifySelf: 'start', border: `1px solid ${c.border}`, borderRadius: 7, padding: '7px 10px', background: c.soft, color: c.ink, fontWeight: 800 }}><Plus size={13} /> Add line item</button>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <input aria-label="Edit tax percent" type="number" min="0" max="100" step="0.01" readOnly={pending} value={taxRate} onChange={(event) => setTaxRate(event.target.value)} style={{ ...inputStyle, flex: '1 1 130px' }} />
        <input aria-label="Edit discount dollars" type="number" min="0" step="0.01" readOnly={pending} value={discount} onChange={(event) => setDiscount(event.target.value)} style={{ ...inputStyle, flex: '1 1 130px' }} />
        <input aria-label="Edit document notes" maxLength={4000} readOnly={pending} value={notes} onChange={(event) => setNotes(event.target.value)} placeholder="Notes" style={{ ...inputStyle, flex: '3 1 240px' }} />
      </div>
      {kind==='quote'&&<section aria-label="Quote revision review" style={{display:'grid',gap:6,border:'1px solid '+c.border,padding:10,borderRadius:8}}><strong>Original recorded draft total: {money(document.totalCents)}</strong>{quoteTotals?<><span>Revised subtotal {money(quoteTotals.subtotalCents)} · Tax {money(quoteTotals.taxCents)} · Discount {money(quoteTotals.discountCents)}</span><strong>Revised total: {money(quoteTotals.totalCents)} ({money(quoteTotals.totalCents-document.totalCents)} change)</strong></>:<p>Enter exact valid quantities, prices, tax and discount before reviewing.</p>}<label><input type="checkbox" checked={reviewed} disabled={pending||!valid||!quoteTotals||revisionChanged||unverifiedSave} onChange={e=>setReviewedBasis(e.target.checked?reviewBasis:'')}/> I reviewed the revised customer, job, line items and total. Save as draft only.</label></section>}
      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
        <button type="button" disabled={pending} onClick={onCancel} style={{ border: `1px solid ${c.border}`, borderRadius: 7, padding: '8px 11px', background: c.soft, color: c.ink, fontWeight: 800 }}>Cancel</button>
        <button disabled={pending || !valid || unverifiedSave || revisionChanged || kind==='quote'&&(!quoteTotals||!reviewed)} style={{ border: 0, borderRadius: 7, padding: '8px 11px', background: c.primary, color: '#fff', fontWeight: 800, opacity: pending || !valid || unverifiedSave ? .55 : 1 }}>Save {kind}</button>
      </div>
    </form>
  );
}

function Stat({ Icon, label, value }: { Icon: LucideIcon; label: string; value: number }) { return <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center', padding: '6px 8px', borderRadius: 7, background: c.soft, color: c.ink, fontSize: 12 }}><Icon size={14} />{value} {label}</span>; }
function Action({ label, onClick, tone = c.blue, disabled, Icon }: { label: string; onClick: () => void; tone?: string; disabled: boolean; Icon?: LucideIcon }) { return <button type="button" disabled={disabled} onClick={onClick} style={{ display: 'inline-flex', alignItems: 'center', gap: 5, border: 0, borderRadius: 6, padding: '7px 10px', background: tone, color: '#fff', fontWeight: 800, cursor: disabled ? 'wait' : 'pointer', opacity: disabled ? .6 : 1 }}>{Icon && <Icon size={13} />}{label}</button>; }
