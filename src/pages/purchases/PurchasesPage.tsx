import { useEffect, useMemo, useRef, useState } from "react";
import { readInvoiceWithAi } from "@/features/purchases/invoiceAi";
import { matchInvoiceItem } from "@/features/purchases/invoiceMatch";
import ProductSearchInput from "@/features/purchases/ProductSearchInput";

import {
  BarChart3,
  BookOpen,
  Building2,
  CalendarClock,
  CreditCard,
  FilePlus2,
  Plus,
  Receipt,
  Search,
  Settings2,
  Truck,
  AlertTriangle,
  AlertCircle,
  ChevronRight,
  Trash2,
  CheckCircle2,
  DollarSign,
  Sparkles,
} from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/lib/supabase";
import { syncEngine } from "@/sync/syncEngine";
import { isOnline, withSyncNote } from "@/sync/connectivity";
import Button from "@/components/ui/Button";
import Input from "@/components/ui/Input";
import Modal from "@/components/ui/Modal";
import { useAuthStore } from "@/stores/authStore";
import { cn, formatCurrency } from "@/lib/utils";
import { formatCuit, isValidCuit } from "@/features/purchases/cuit";
import { multiplyMoney } from "@/features/purchases/money";
import {
  createPurchase,
  getSupplierLedger,
  initializePurchases,
  listPurchaseCatalogs,
  listPurchaseProducts,
  listPurchases,
  lookupSupplierInArca,
  listSuppliers,
  listVatSummary,
  recordSupplierPayment,
  saveConcept,
  saveSupplier,
  setSupplierActive,
} from "@/features/purchases/purchasesService";
import type {
  PaymentMethod,
  PurchaseConcept,
  PurchaseDocument,
  PurchaseDraftItem,
  Supplier,
  SupplierLedgerMovement,
  TaxType,
} from "@/features/purchases/types";

type Section =
  | "dashboard"
  | "documents"
  | "suppliers"
  | "payments"
  | "vat"
  | "concepts";

const SECTIONS: Array<{ id: Section; label: string; icon: typeof BarChart3 }> = [
  { id: "dashboard", label: "Dashboard", icon: BarChart3 },
  { id: "documents", label: "Comprobantes", icon: Receipt },
  { id: "suppliers", label: "Proveedores", icon: Truck },
  { id: "payments", label: "Pagos", icon: CreditCard },
  { id: "vat", label: "IVA Compras", icon: BookOpen },
  { id: "concepts", label: "Conceptos", icon: Settings2 },
];

const emptySupplier = {
  legal_name: "",
  trade_name: "",
  cuit: "",
  vat_condition: "",
  address: "",
  city: "",
  province: "",
  postal_code: "",
  phone: "",
  email: "",
  notes: "",
  active: true,
};

const emptyItem = (): PurchaseDraftItem => ({
  description: "",
  quantity: "1",
  unit_cost: "",
  vat_rate: "21",
});

export default function PurchasesPage() {
  const { profile } = useAuthStore();
  const businessId = profile?.business_id;
  const [section, setSection] = useState<Section>("dashboard");
  const [loading, setLoading] = useState(true);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [purchases, setPurchases] = useState<PurchaseDocument[]>([]);
  const [concepts, setConcepts] = useState<PurchaseConcept[]>([]);
  const [taxes, setTaxes] = useState<TaxType[]>([]);
  const [methods, setMethods] = useState<PaymentMethod[]>([]);
  const [products, setProducts] = useState<any[]>([]);
  const [supplierSearch, setSupplierSearch] = useState("");
  const [supplierOrder, setSupplierOrder] = useState("legal_name");
  const [supplierModal, setSupplierModal] = useState(false);
  const [supplierForm, setSupplierForm] = useState<any>(emptySupplier);
  const [purchaseModal, setPurchaseModal] = useState(false);
  const [paymentModal, setPaymentModal] = useState(false);
  const [ledgerSupplier, setLedgerSupplier] = useState<Supplier | null>(null);
  const [ledger, setLedger] = useState<SupplierLedgerMovement[]>([]);
  const [vatRows, setVatRows] = useState<any[]>([]);

  async function reload() {
    if (!businessId) return;
    setLoading(true);
    try {
      await initializePurchases(businessId);
      const [supplierRows, purchaseRows, catalogs, productRows] =
        await Promise.all([
          listSuppliers(businessId, supplierSearch, supplierOrder),
          listPurchases(businessId),
          listPurchaseCatalogs(businessId),
          listPurchaseProducts(businessId),
        ]);
      setSuppliers(supplierRows);
      setPurchases(purchaseRows);
      setConcepts(catalogs.concepts);
      setTaxes(catalogs.taxes);
      setMethods(catalogs.methods);
      setProducts(productRows);
    } catch (error: any) {
      toast.error(error.message || "No se pudo cargar Compras");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    reload();
    // Al sincronizar lo cargado sin conexión, recargar con los datos del servidor.
    return syncEngine.onSynced(() => { reload(); });
  }, [businessId]);

  useEffect(() => {
    if (!businessId || section !== "suppliers") return;
    const timer = setTimeout(
      () =>
        listSuppliers(businessId, supplierSearch, supplierOrder)
          .then(setSuppliers)
          .catch(() => {}),
      250,
    );
    return () => clearTimeout(timer);
  }, [businessId, supplierSearch, supplierOrder, section]);

  async function openLedger(supplier: Supplier) {
    if (!businessId) return;
    try {
      setLedger(await getSupplierLedger(businessId, supplier.id));
      setLedgerSupplier(supplier);
    } catch (error: any) {
      toast.error(error.message || "No se pudo cargar la cuenta corriente");
    }
  }

  const monthKey = new Date().toISOString().slice(0, 7);
  const monthPurchases = purchases.filter(
    (p) => p.document_date.startsWith(monthKey) && p.status === "confirmed",
  );
  const metrics = {
    month: monthPurchases.reduce((sum, p) => sum + Number(p.total), 0),
    vat: monthPurchases.reduce(
      (sum, p: any) => sum + Number(p.vat_total || 0),
      0,
    ),
    debt: purchases.reduce((sum, p) => sum + Number(p.balance_due || 0), 0),
    pending: purchases.filter((p) => Number(p.balance_due) > 0).length,
    due: purchases.filter(
      (p) =>
        p.due_date &&
        Number(p.balance_due) > 0 &&
        new Date(p.due_date) <= new Date(Date.now() + 7 * 86400000),
    ).length,
  };

  if (loading)
    return (
      <div className="h-80 grid place-items-center">
        <div className="w-8 h-8 rounded-full border-2 border-[#947FF8] border-t-transparent animate-spin" />
      </div>
    );

  return (
    <div className="animate-fade-in space-y-6 max-w-7xl mx-auto w-full pb-10">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 bg-[#0E1629] border border-white/[0.08] rounded-2xl p-6 shadow-xl relative overflow-hidden">
        <div className="absolute top-0 right-0 w-80 h-32 bg-gradient-to-bl from-[#3E73F5]/10 via-[#947FF8]/10 to-transparent rounded-full blur-3xl pointer-events-none" />

        <div className="relative z-10">
          <div className="flex items-center gap-2 mb-1.5">
            <span className="w-2 h-2 rounded-full bg-emerald-400 shadow-[0_0_8px_#34d399]" />
            <span className="text-[11px] font-bold text-[#947FF8] tracking-widest uppercase">
              Módulo de Compras
            </span>
          </div>
          <h1 className="cg-title text-[clamp(1.6rem,3.5vw,2.25rem)] text-[#FCFCFD]">
            Compras & Proveedores
          </h1>
          <p className="text-xs text-[#9CA6BA] mt-1.5">
            Gestión integral de gastos, facturas de compras, pagos y control de IVA
          </p>
        </div>

        <div className="relative z-10 flex items-center gap-2.5 flex-wrap sm:flex-nowrap">
          <Button
            variant="secondary"
            onClick={() => setSupplierModal(true)}
            className="h-10 px-4 rounded-xl text-xs font-bold border border-white/[0.08] hover:bg-white/[0.08] transition-all"
          >
            <Building2 className="w-4 h-4 mr-2 text-[#9CA6BA]" /> Nuevo Proveedor
          </Button>
          <Button
            onClick={() => setPurchaseModal(true)}
            className="h-10 px-4 rounded-xl text-xs font-bold gradient-cajago-btn shadow-lg shadow-[#3E73F5]/25 hover:scale-[1.01] active:scale-[0.99] transition-all"
          >
            <FilePlus2 className="w-4 h-4 mr-2" /> Nueva Compra
          </Button>
        </div>
      </div>

      {/* Segmented Section Tabs */}
      <div className="bg-[#0E1629] border border-white/[0.08] p-1.5 rounded-2xl flex flex-wrap gap-1.5 shadow-lg">
        {SECTIONS.map((item) => {
          const active = section === item.id;
          return (
            <button
              key={item.id}
              onClick={() => setSection(item.id)}
              className={cn(
                "flex-1 sm:flex-initial flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold transition-all duration-200",
                active
                  ? "bg-gradient-to-r from-[#3E73F5]/20 via-[#947FF8]/20 to-[#DE9BD3]/20 border border-[#947FF8]/40 text-[#FCFCFD] shadow-sm"
                  : "text-[#9CA6BA] hover:text-[#FCFCFD] hover:bg-white/[0.04] border border-transparent"
              )}
            >
              <item.icon className={cn("w-4 h-4", active ? "text-[#947FF8]" : "text-[#9CA6BA]")} />
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>

      {/* Dynamic Tab Body */}
      {section === "dashboard" && (
        <Dashboard
          metrics={metrics}
          purchases={purchases}
          suppliers={suppliers}
          onDocuments={() => setSection("documents")}
        />
      )}
      {section === "documents" && (
        <Documents purchases={purchases} onNew={() => setPurchaseModal(true)} />
      )}
      {section === "suppliers" && (
        <Suppliers
          suppliers={suppliers}
          search={supplierSearch}
          order={supplierOrder}
          onSearch={setSupplierSearch}
          onOrder={setSupplierOrder}
          onEdit={(s: Supplier) => {
            setSupplierForm(s);
            setSupplierModal(true);
          }}
          onLedger={openLedger}
          onToggle={async (s: Supplier) => {
            if (!businessId) return;
            await setSupplierActive(businessId, s.id, !s.active);
            toast.success(withSyncNote(s.active ? "Proveedor desactivado" : "Proveedor activado"));
            reload();
          }}
        />
      )}
      {section === "payments" && (
        <Payments purchases={purchases} onNew={() => setPaymentModal(true)} />
      )}
      {section === "vat" && (
        <VatReport
          rows={vatRows}
          onLoad={async (from: string, to: string) => {
            if (!businessId) return;
            try {
              setVatRows(await listVatSummary(businessId, from, to));
            } catch (error: any) {
              toast.error(error.message || "No se pudo cargar el resumen de IVA");
            }
          }}
        />
      )}
      {section === "concepts" && (
        <Concepts
          concepts={concepts}
          onSave={async (name: string) => {
            if (!businessId) return;
            await saveConcept(businessId, { name });
            toast.success(withSyncNote("Concepto creado"));
            reload();
          }}
        />
      )}

      {/* Modals */}
      <SupplierForm
        open={supplierModal}
        value={supplierForm}
        onClose={() => {
          setSupplierModal(false);
          setSupplierForm(emptySupplier);
        }}
        onSave={async (value: any) => {
          if (!businessId) return;
          if (value.cuit?.trim() && !isValidCuit(value.cuit))
            throw new Error("El CUIT no es válido. Dejalo vacío si es compra informal.");
          await saveSupplier(businessId, value);
          toast.success(
            withSyncNote(value.id ? "Proveedor actualizado" : "Proveedor creado"),
          );
          setSupplierModal(false);
          setSupplierForm(emptySupplier);
          reload();
        }}
      />
      <PurchaseForm
        open={purchaseModal}
        suppliers={suppliers.filter((s) => s.active)}
        concepts={concepts.filter((c) => c.active)}
        taxes={taxes.filter((t) => t.active)}
        methods={methods}
        products={products}
        purchases={purchases}
        onClose={() => setPurchaseModal(false)}
        onOpenNewSupplier={() => {
          setSupplierForm({ ...emptySupplier, is_informal: true });
          setSupplierModal(true);
        }}
        onQuickCreateInformalSupplier={async () => {
          if (!businessId) return null;
          const existing = suppliers.find(
            (s) =>
              !s.cuit &&
              (s.name.toLowerCase().includes("informal") ||
                s.name.toLowerCase().includes("sin cuit") ||
                s.name.toLowerCase().includes("varios"))
          );
          if (existing) {
            return existing;
          }
          const created = await saveSupplier(businessId, {
            name: "Proveedor informal (Sin CUIT)",
            legal_name: "Proveedor informal (Sin CUIT)",
            cuit: null,
            vat_condition: "Consumidor Final",
          });
          reload();
          return created;
        }}
        onSave={async (data: any) => {
          if (!businessId) return;
          const purchaseId = await createPurchase({ ...data, businessId });
          toast.success(
            purchaseId
              ? "Comprobante registrado con cuenta corriente y asiento contable"
              : "Comprobante guardado sin conexión · se registra con su asiento al volver la conexión",
          );
          setPurchaseModal(false);
          reload();
        }}
      />
      <PaymentForm
        open={paymentModal}
        suppliers={suppliers.filter((s) => s.active)}
        purchases={purchases}
        methods={methods}
        onClose={() => setPaymentModal(false)}
        onSave={async (data: any) => {
          if (!businessId) return;
          const paymentId = await recordSupplierPayment({ ...data, businessId });
          toast.success(
            paymentId
              ? "Pago registrado con éxito"
              : "Pago guardado sin conexión · se registra al volver la conexión",
          );
          setPaymentModal(false);
          reload();
        }}
      />
      <LedgerModal
        supplier={ledgerSupplier}
        movements={ledger}
        onClose={() => setLedgerSupplier(null)}
      />
    </div>
  );
}

function Dashboard({ metrics, purchases, suppliers, onDocuments }: any) {
  const cards = [
    {
      label: "Compras del mes",
      value: metrics.month,
      isMoney: true,
      icon: Truck,
      color: "text-[#3E73F5]",
      bg: "bg-[#3E73F5]/15 border-[#3E73F5]/25",
    },
    {
      label: "IVA crédito fiscal",
      value: metrics.vat,
      isMoney: true,
      icon: Receipt,
      color: "text-[#947FF8]",
      bg: "bg-[#947FF8]/15 border-[#947FF8]/25",
    },
    {
      label: "Deuda proveedores",
      value: metrics.debt,
      isMoney: true,
      icon: CreditCard,
      color: "text-rose-400",
      bg: "bg-rose-500/15 border-rose-500/25",
    },
    {
      label: "Facturas pendientes",
      value: metrics.pending,
      isMoney: false,
      icon: CalendarClock,
      color: "text-amber-400",
      bg: "bg-amber-500/15 border-amber-500/25",
    },
    {
      label: "Próximos vencimientos",
      value: metrics.due,
      isMoney: false,
      icon: AlertTriangle,
      color: "text-[#DE9BD3]",
      bg: "bg-[#DE9BD3]/15 border-[#DE9BD3]/25",
    },
  ];

  return (
    <div className="space-y-6">
      {/* Metric Cards Grid */}
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-3.5">
        {cards.map((c) => (
          <div
            key={c.label}
            className="bg-[#0E1629] border border-white/[0.08] rounded-2xl p-4.5 shadow-lg relative overflow-hidden transition-all duration-200 hover:border-white/20"
          >
            <div className="flex items-start justify-between mb-3">
              <p className="text-xs font-semibold text-[#9CA6BA] truncate">{c.label}</p>
              <div className={cn("w-8 h-8 rounded-xl flex items-center justify-center border shrink-0", c.bg)}>
                <c.icon className={cn("w-4 h-4", c.color)} />
              </div>
            </div>
            <p className="text-2xl font-bold text-[#FCFCFD] tracking-tight font-mono tabular-nums truncate">
              {c.isMoney ? formatCurrency(c.value) : c.value}
            </p>
          </div>
        ))}
      </div>

      {/* Latest Documents Preview */}
      <div className="bg-[#0E1629] border border-white/[0.08] rounded-2xl p-5 shadow-xl">
        <div className="flex items-center justify-between mb-4 pb-2 border-b border-white/[0.06]">
          <div>
            <h2 className="text-sm font-bold text-[#FCFCFD]">Últimos Comprobantes de Compra</h2>
            <p className="text-xs text-[#9CA6BA] mt-0.5">Operaciones registradas recientemente en tu negocio</p>
          </div>
          <Button
            variant="ghost"
            size="sm"
            onClick={onDocuments}
            className="text-xs font-semibold text-[#947FF8] hover:text-[#FCFCFD] hover:bg-white/[0.05]"
          >
            Ver todos <ChevronRight className="w-3.5 h-3.5 ml-1" />
          </Button>
        </div>
        <Documents purchases={purchases.slice(0, 5)} compact />
      </div>

      <div className="flex items-center gap-2 text-xs text-[#9CA6BA]/70 px-1">
        <CheckCircle2 className="w-4 h-4 text-emerald-400/80" />
        <span>{suppliers.length} proveedores dados de alta en el sistema.</span>
      </div>
    </div>
  );
}

function Documents({
  purchases,
  onNew,
  compact = false,
}: {
  purchases: PurchaseDocument[];
  onNew?: () => void;
  compact?: boolean;
}) {
  return (
    <div className={compact ? "" : "space-y-4"}>
      {!compact && (
        <div className="flex items-center justify-between">
          <p className="text-xs font-medium text-[#9CA6BA]">
            {purchases.length} comprobante{purchases.length !== 1 ? "s" : ""} registrado{purchases.length !== 1 ? "s" : ""}
          </p>
          {onNew && (
            <Button
              onClick={onNew}
              size="sm"
              className="gradient-cajago-btn font-bold text-xs shadow-md"
            >
              <Plus className="w-4 h-4 mr-1.5" /> Nuevo comprobante
            </Button>
          )}
        </div>
      )}

      <div className="overflow-x-auto rounded-2xl border border-white/[0.08] bg-[#0E1629] shadow-xl">
        <table className="w-full text-left text-xs">
          <thead className="bg-white/[0.03] border-b border-white/[0.06] text-[11px] font-bold uppercase tracking-wider text-[#9CA6BA]">
            <tr>
              <th className="px-4 py-3.5">Fecha</th>
              <th className="px-4 py-3.5">Proveedor</th>
              <th className="px-4 py-3.5">Comprobante</th>
              <th className="px-4 py-3.5 text-right">Total</th>
              <th className="px-4 py-3.5 text-right">Saldo</th>
              <th className="px-4 py-3.5 text-center">Estado</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/[0.04]">
            {purchases.map((p) => (
              <tr key={p.id} className="hover:bg-white/[0.02] transition-colors">
                <td className="px-4 py-3.5 whitespace-nowrap text-[#9CA6BA] font-mono">
                  {new Date(`${p.document_date}T12:00:00`).toLocaleDateString("es-AR")}
                </td>
                <td className="px-4 py-3.5 font-semibold text-[#FCFCFD]">
                  {p.supplier?.legal_name || p.supplier?.name}
                </td>
                <td className="px-4 py-3.5 font-mono text-[#9CA6BA]">
                  <span className="font-semibold text-[#FCFCFD]">
                    {p.document_type.replace("_", " ").toUpperCase()} {p.letter || ""}
                  </span>{" "}
                  {p.point_of_sale || p.document_number ? (
                    `${p.point_of_sale ? String(p.point_of_sale).padStart(4, "0") : "0000"}-${p.document_number ? String(p.document_number).padStart(8, "0") : ""}`
                  ) : (
                    <span className="text-[#9CA6BA]/60 text-xs italic">S/N</span>
                  )}
                  {!p.is_fiscal && (
                    <span className="ml-2 text-[10px] px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-400 border border-amber-500/20 font-bold">
                      NO FISCAL
                    </span>
                  )}
                </td>
                <td className="px-4 py-3.5 text-right font-bold text-[#FCFCFD] font-mono tabular-nums">
                  {formatCurrency(Number(p.total))}
                </td>
                <td className="px-4 py-3.5 text-right font-bold text-amber-400 font-mono tabular-nums">
                  {formatCurrency(Number(p.balance_due))}
                </td>
                <td className="px-4 py-3.5 text-center">
                  <span
                    className={cn(
                      "inline-flex px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider border",
                      p.status === "confirmed"
                        ? "bg-emerald-500/10 text-emerald-400 border-emerald-500/25"
                        : p.status === "pending"
                        ? "bg-amber-500/10 text-amber-400 border-amber-500/25"
                        : "bg-rose-500/10 text-rose-400 border-rose-500/25"
                    )}
                  >
                    {p.status}
                  </span>
                </td>
              </tr>
            ))}
            {purchases.length === 0 && (
              <tr>
                <td colSpan={6} className="px-4 py-12 text-center text-[#9CA6BA]/60 text-xs">
                  Sin comprobantes registrados
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Suppliers({
  suppliers,
  search,
  order,
  onSearch,
  onOrder,
  onEdit,
  onLedger,
  onToggle,
}: any) {
  return (
    <div className="space-y-4">
      {/* Search & Sort Filters */}
      <div className="grid sm:grid-cols-[1fr_240px] gap-3">
        <Input
          value={search}
          onChange={(e) => onSearch(e.target.value)}
          placeholder="Buscar por CUIT, razón social o nombre..."
          icon={<Search className="w-4 h-4 text-[#9CA6BA]" />}
        />
        <select
          value={order}
          onChange={(e) => onOrder(e.target.value)}
          className="h-11 rounded-xl bg-[#0E1629] text-[#FCFCFD] border border-white/[0.08] px-3.5 text-xs focus:outline-none focus:ring-1 focus:ring-[#947FF8] focus:border-[#947FF8]"
        >
          <option value="legal_name" className="bg-[#0E1629] text-[#FCFCFD]">Ordenar por razón social</option>
          <option value="name" className="bg-[#0E1629] text-[#FCFCFD]">Ordenar por nombre</option>
          <option value="cuit" className="bg-[#0E1629] text-[#FCFCFD]">Ordenar por CUIT</option>
          <option value="created_at" className="bg-[#0E1629] text-[#FCFCFD]">Ordenar por fecha de alta</option>
        </select>
      </div>

      {/* Symmetrical Grid of Supplier Cards */}
      <div className="grid md:grid-cols-2 xl:grid-cols-3 gap-3.5">
        {suppliers.map((s: Supplier) => (
          <div
            key={s.id}
            className={cn(
              "bg-[#0E1629] border border-white/[0.08] rounded-2xl p-5 shadow-lg relative overflow-hidden transition-all duration-200 hover:border-white/20 flex flex-col justify-between",
              !s.active && "opacity-50"
            )}
          >
            <div>
              <div className="flex items-start justify-between gap-3 mb-2">
                <div className="min-w-0 flex-1">
                  <h3 className="font-bold text-[#FCFCFD] text-sm truncate">
                    {s.legal_name || s.name}
                  </h3>
                  <p className="text-xs text-[#9CA6BA] mt-0.5 truncate">
                    {s.trade_name || "Sin nombre comercial"}
                  </p>
                </div>
                <span
                  className={cn(
                    "text-[10px] font-bold px-2 py-0.5 rounded-full border shrink-0 uppercase tracking-wider",
                    s.active
                      ? "bg-emerald-500/10 text-emerald-400 border-emerald-500/25"
                      : "bg-white/[0.05] text-[#9CA6BA] border-white/10"
                  )}
                >
                  {s.active ? "Activo" : "Inactivo"}
                </span>
              </div>

              <div className="space-y-1.5 py-2.5 border-t border-b border-white/[0.06] my-3 text-xs text-[#9CA6BA]">
                <div className="flex items-center justify-between">
                  <span>CUIT:</span>
                  <span className="font-mono text-[#FCFCFD] font-medium">{s.cuit ? formatCuit(s.cuit) : "Sin CUIT"}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span>Ubicación:</span>
                  <span className="truncate max-w-[180px] text-[#FCFCFD]">{[s.city, s.province].filter(Boolean).join(", ") || "No especificada"}</span>
                </div>
                {s.phone && (
                  <div className="flex items-center justify-between">
                    <span>Teléfono:</span>
                    <span className="font-mono text-[#FCFCFD]">{s.phone}</span>
                  </div>
                )}
              </div>
            </div>

            <div className="flex items-center gap-2 pt-1">
              <Button size="sm" variant="secondary" onClick={() => onEdit(s)} className="flex-1 text-xs">
                Editar
              </Button>
              <Button size="sm" variant="outline" onClick={() => onLedger(s)} className="flex-1 text-xs border-white/[0.08] hover:bg-white/5">
                Cta. Cte.
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => onToggle(s)}
                className="text-xs text-[#9CA6BA] hover:text-white"
              >
                {s.active ? "Desactivar" : "Activar"}
              </Button>
            </div>
          </div>
        ))}
        {suppliers.length === 0 && (
          <div className="col-span-full bg-[#0E1629] border border-white/[0.08] rounded-2xl p-12 text-center text-[#9CA6BA]/60 text-xs">
            No se encontraron proveedores
          </div>
        )}
      </div>
    </div>
  );
}

function Payments({
  purchases,
  onNew,
}: {
  purchases: PurchaseDocument[];
  onNew: () => void;
}) {
  const pending = purchases.filter((p) => Number(p.balance_due) > 0);
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between bg-[#0E1629] border border-white/[0.08] rounded-2xl p-5 shadow-lg">
        <div>
          <h2 className="text-base font-bold text-[#FCFCFD]">Pagos a Proveedores</h2>
          <p className="text-xs text-[#9CA6BA] mt-0.5">
            Comprobantes con saldo pendiente de pago o imputación
          </p>
        </div>
        <Button onClick={onNew} className="gradient-cajago-btn font-bold text-xs shadow-md">
          <CreditCard className="w-4 h-4 mr-2" /> Registrar Pago
        </Button>
      </div>
      <Documents purchases={pending} compact />
    </div>
  );
}

function VatReport({ rows, onLoad }: any) {
  const now = new Date(),
    [from, setFrom] = useState(
      `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-01`,
    ),
    [to, setTo] = useState(now.toISOString().slice(0, 10));

  const totals = rows.reduce(
    (a: any, r: any) => ({
      net: a.net + Number(r.taxable_net),
      v105: a.v105 + Number(r.vat_105),
      v21: a.v21 + Number(r.vat_21),
      v27: a.v27 + Number(r.vat_27),
      perceptions: a.perceptions + Number(r.perceptions),
      other: a.other + Number(r.other_taxes),
      total: a.total + Number(r.total),
    }),
    { net: 0, v105: 0, v21: 0, v27: 0, perceptions: 0, other: 0, total: 0 },
  );

  const labels: Record<string, string> = {
    net: "Neto Gravado",
    v105: "IVA 10,5%",
    v21: "IVA 21%",
    v27: "IVA 27%",
    perceptions: "Percepciones",
    other: "Otros Tributos",
    total: "Total Facturado",
  };

  return (
    <div className="space-y-5">
      {/* Date Filter Card */}
      <div className="bg-[#0E1629] border border-white/[0.08] rounded-2xl p-5 shadow-lg flex flex-col sm:flex-row sm:items-end gap-3.5">
        <div className="flex-1">
          <Input
            label="Fecha Desde"
            type="date"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
          />
        </div>
        <div className="flex-1">
          <Input
            label="Fecha Hasta"
            type="date"
            value={to}
            onChange={(e) => setTo(e.target.value)}
          />
        </div>
        <Button onClick={() => onLoad(from, to)} className="gradient-cajago-btn font-bold text-xs h-11 px-6 shadow-md">
          Consultar IVA Compras
        </Button>
      </div>

      {/* Symmetrical Totals Breakdown */}
      <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-7 gap-3">
        {Object.entries(totals).map(([key, value]) => (
          <div key={key} className="bg-[#0E1629] border border-white/[0.08] rounded-2xl p-4 shadow-lg">
            <p className="text-[10px] uppercase tracking-wider font-semibold text-[#9CA6BA] truncate">
              {labels[key]}
            </p>
            <p className="text-base font-bold text-[#FCFCFD] font-mono tabular-nums mt-1.5 truncate">
              {formatCurrency(value as number)}
            </p>
          </div>
        ))}
      </div>

      <p className="text-xs text-[#9CA6BA]/60 px-1">
        * El reporte de IVA Compras incluye únicamente comprobantes fiscales válidos y confirmados.
      </p>
    </div>
  );
}

function Concepts({
  concepts,
  onSave,
}: {
  concepts: PurchaseConcept[];
  onSave: (name: string) => Promise<void>;
}) {
  const [name, setName] = useState("");
  return (
    <div className="grid lg:grid-cols-[380px_1fr] gap-5">
      <div className="bg-[#0E1629] border border-white/[0.08] rounded-2xl p-6 shadow-lg space-y-4">
        <div>
          <h2 className="text-sm font-bold text-[#FCFCFD]">Nuevo Concepto de Gasto</h2>
          <p className="text-xs text-[#9CA6BA] mt-0.5">Clasificá tus facturas de compra y servicios</p>
        </div>
        <Input
          label="Nombre del concepto"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Ej: Alquiler, Seguros, Papelería..."
        />
        <Button
          className="w-full gradient-cajago-btn font-bold text-xs shadow-md mt-2"
          disabled={!name.trim()}
          onClick={async () => {
            await onSave(name);
            setName("");
          }}
        >
          Crear Concepto
        </Button>
      </div>

      <div className="bg-[#0E1629] border border-white/[0.08] rounded-2xl p-6 shadow-lg">
        <h3 className="text-xs font-bold uppercase tracking-wider text-[#9CA6BA] mb-4">
          Conceptos Registrados ({concepts.length})
        </h3>
        <div className="flex flex-wrap gap-2.5">
          {concepts.map((c) => (
            <span
              key={c.id}
              className="px-3.5 py-2 rounded-xl bg-white/[0.04] border border-white/[0.08] text-xs font-semibold text-[#FCFCFD]"
            >
              {c.name}
            </span>
          ))}
          {concepts.length === 0 && (
            <p className="text-xs text-[#9CA6BA]/60">Sin conceptos creados aún</p>
          )}
        </div>
      </div>
    </div>
  );
}

function SupplierForm({ open, value, onClose, onSave }: any) {
  const [form, setForm] = useState(value),
    [saving, setSaving] = useState(false),
    [error, setError] = useState("");

  useEffect(() => setForm(value), [value, open]);

  const hasName = Boolean(
    (form.legal_name || form.trade_name || form.name || "").trim()
  );

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={form.id ? "Editar Proveedor" : "Nuevo Proveedor"}
      size="lg"
    >
      <div className="space-y-4">
        {/* Selector de Modo: Fiscal vs Informal */}
        <div className="flex items-center gap-2 p-1 bg-white/[0.04] border border-white/[0.08] rounded-xl">
          <button
            type="button"
            onClick={() => setForm((prev: any) => ({ ...prev, is_informal: false }))}
            className={cn(
              "flex-1 py-2 px-3 rounded-lg text-xs font-semibold transition-all flex items-center justify-center gap-2",
              !form.is_informal
                ? "bg-[#947FF8] text-white shadow-sm"
                : "text-slate-400 hover:text-white"
            )}
          >
            <span>🧾 Proveedor Fiscal (con CUIT)</span>
          </button>
          <button
            type="button"
            onClick={() =>
              setForm((prev: any) => ({
                ...prev,
                is_informal: true,
                vat_condition: prev.vat_condition || "Consumidor Final",
              }))
            }
            className={cn(
              "flex-1 py-2 px-3 rounded-lg text-xs font-semibold transition-all flex items-center justify-center gap-2",
              form.is_informal
                ? "bg-amber-500/20 text-amber-300 border border-amber-500/40 shadow-sm"
                : "text-slate-400 hover:text-white"
            )}
          >
            <span>📝 Compra informal / Sin CUIT</span>
          </button>
        </div>

        {form.is_informal ? (
          <div className="p-3 rounded-xl bg-amber-500/[0.08] border border-amber-500/25 text-amber-300 text-xs flex items-center gap-2.5">
            <span className="text-base shrink-0">💡</span>
            <span>
              <b>Modo informal activo:</b> Ingresá solo el nombre o apodo del proveedor. El CUIT, la Razón Social y los datos fiscales son 100% opcionales.
            </span>
          </div>
        ) : (
          <div className="p-2.5 rounded-xl bg-white/[0.03] border border-white/[0.06] text-slate-300 text-xs flex items-center gap-2">
            <span className="text-sm">🧾</span>
            <span>Completá el CUIT para consultar los datos oficiales en ARCA automáticamente o cargalos a mano.</span>
          </div>
        )}

        <div className="grid sm:grid-cols-2 gap-4">
          <Input
            label={form.is_informal ? "Nombre o Apodo del Proveedor *" : "Razón Social *"}
            value={form.legal_name || form.name || ""}
            onChange={(e) =>
              setForm({
                ...form,
                legal_name: e.target.value,
                name: e.target.value,
              })
            }
            placeholder={
              form.is_informal
                ? "Ej: Distribuidora Central, Juan, Proveedor X..."
                : "Ej: Distribuidora Central S.A."
            }
            required
          />
          <Input
            label="Nombre Comercial (Opcional)"
            value={form.trade_name || ""}
            onChange={(e) => setForm({ ...form, trade_name: e.target.value })}
            placeholder="Ej: Mayorista Central"
          />
        </div>

        <div className="grid sm:grid-cols-2 gap-4 items-end">
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-xs font-semibold text-[#9CA6BA]">
                {form.is_informal ? "CUIT (Opcional)" : "CUIT (Opcional para compras informales)"}
              </label>
              {Boolean(form.cuit?.trim()) && (
                <button
                  type="button"
                  disabled={!isValidCuit(form.cuit || "")}
                  onClick={async () => {
                    setError("");
                    try {
                      const official = await lookupSupplierInArca(form.cuit);
                      setForm({
                        ...form,
                        ...official,
                        cuit: formatCuit(official.cuit || form.cuit),
                      });
                    } catch (e: any) {
                      setError(e.message);
                    }
                  }}
                  className="text-[11px] font-bold text-[#947FF8] hover:text-[#B785F3] disabled:opacity-30 disabled:pointer-events-none transition-colors"
                >
                  🔍 Consultar en ARCA
                </button>
              )}
            </div>
            <Input
              value={form.cuit || ""}
              onChange={(e) =>
                setForm({ ...form, cuit: formatCuit(e.target.value) })
              }
              placeholder={
                form.is_informal ? "Opcional (dejalo en blanco)" : "30-12345678-9 (opcional)"
              }
            />
          </div>

          <div>
            <label className="text-xs font-semibold text-[#9CA6BA] block mb-1.5">
              Condición frente al IVA
            </label>
            <select
              value={form.vat_condition || ""}
              onChange={(e) =>
                setForm({ ...form, vat_condition: e.target.value })
              }
              className="w-full h-11 rounded-xl bg-[#0E1629] text-[#FCFCFD] border border-white/[0.08] px-3.5 text-xs focus:outline-none focus:ring-1 focus:ring-[#947FF8] focus:border-[#947FF8]"
            >
              <option value="" className="bg-[#0E1629] text-[#FCFCFD]">
                {form.is_informal ? "Consumidor Final / Sin CUIT (por defecto)" : "Seleccionar condición"}
              </option>
              <option value="Consumidor Final" className="bg-[#0E1629] text-[#FCFCFD]">
                Consumidor Final / Sin CUIT
              </option>
              <option value="IVA Responsable Inscripto" className="bg-[#0E1629] text-[#FCFCFD]">
                IVA Responsable Inscripto
              </option>
              <option value="Responsable Monotributo" className="bg-[#0E1629] text-[#FCFCFD]">
                Responsable Monotributo
              </option>
              <option value="IVA Exento" className="bg-[#0E1629] text-[#FCFCFD]">
                IVA Exento
              </option>
            </select>
          </div>
        </div>

        <div className="grid sm:grid-cols-2 gap-4">
          <Input
            label="Domicilio"
            value={form.address || ""}
            onChange={(e) => setForm({ ...form, address: e.target.value })}
            placeholder="Calle y número"
          />
          <Input
            label="Localidad"
            value={form.city || ""}
            onChange={(e) => setForm({ ...form, city: e.target.value })}
            placeholder="Ciudad"
          />
        </div>

        <div className="grid sm:grid-cols-2 gap-4">
          <Input
            label="Provincia"
            value={form.province || ""}
            onChange={(e) => setForm({ ...form, province: e.target.value })}
            placeholder="Provincia"
          />
          <Input
            label="Código Postal"
            value={form.postal_code || ""}
            onChange={(e) => setForm({ ...form, postal_code: e.target.value })}
            placeholder="CP"
          />
        </div>

        <div className="grid sm:grid-cols-2 gap-4">
          <Input
            label="Teléfono"
            value={form.phone || ""}
            onChange={(e) => setForm({ ...form, phone: e.target.value })}
            placeholder="Número de contacto"
          />
          <Input
            label="Email"
            type="email"
            value={form.email || ""}
            onChange={(e) => setForm({ ...form, email: e.target.value })}
            placeholder="correo@proveedor.com"
          />
        </div>

        <Input
          label="Observaciones"
          value={form.notes || ""}
          onChange={(e) => setForm({ ...form, notes: e.target.value })}
          placeholder="Notas internas adicionales (ej: pago en efectivo, contacto, etc.)"
        />

        {error && (
          <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/25 text-rose-400 text-xs">
            {error}
          </div>
        )}

        <div className="flex justify-end gap-2.5 pt-2">
          <Button variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button
            disabled={saving || !hasName}
            className="gradient-cajago-btn font-bold shadow-md"
            onClick={async () => {
              setSaving(true);
              setError("");
              if (form.cuit?.trim() && !isValidCuit(form.cuit)) {
                setError("El CUIT no es válido. Si es una compra o proveedor informal, podés dejar el CUIT vacío y guardar directamente.");
                setSaving(false);
                return;
              }
              try {
                await onSave(form);
              } catch (e: any) {
                setError(e.message);
              } finally {
                setSaving(false);
              }
            }}
          >
            {saving ? "Guardando..." : "Guardar Proveedor"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function PurchaseForm({
  open,
  suppliers,
  concepts,
  taxes,
  methods,
  products,
  purchases = [],
  onClose,
  onSave,
  onOpenNewSupplier,
  onQuickCreateInformalSupplier,
}: any) {
  const [supplierId, setSupplierId] = useState(""),
    [doc, setDoc] = useState<any>({
      document_type: "internal",
      letter: "",
      point_of_sale: "",
      document_number: "",
      document_date: new Date().toISOString().slice(0, 10),
      due_date: "",
      payment_condition: "account",
      payment_method_id: "",
      currency: "ARS",
      is_fiscal: false,
      is_internal: true,
      notes: "",
    }),
    [items, setItems] = useState<PurchaseDraftItem[]>([emptyItem()]),
    [extraTaxes, setExtraTaxes] = useState<any[]>([]),
    [updateStock, setUpdateStock] = useState(true),
    [saving, setSaving] = useState(false),
    [error, setError] = useState(""),
    [reading, setReading] = useState(false),
    invoiceInput = useRef<HTMLInputElement>(null);

  const selectBaseClass =
    "w-full h-11 rounded-[10px] bg-white/[0.035] text-[#FCFCFD] border border-white/10 px-3 text-sm focus:outline-none focus:ring-[3px] focus:ring-[#947FF8]/20 focus:border-[#947FF8] hover:border-white/20 hover:bg-white/[0.05] transition-all cursor-pointer";

  const isInformal = doc.is_internal || doc.document_type === "internal";

  const createEmptyItem = () => ({
    description: "",
    quantity: "1",
    unit_cost: "",
    vat_rate: isInformal ? "0" : "21",
  });

  async function handleQuickInformalSupplier() {
    setError("");
    const existing = suppliers.find(
      (s: Supplier) =>
        !s.cuit &&
        (s.name.toLowerCase().includes("informal") ||
          s.name.toLowerCase().includes("sin cuit") ||
          s.name.toLowerCase().includes("varios"))
    );
    if (existing) {
      setSupplierId(existing.id);
      toast.success(`Proveedor "${existing.name}" seleccionado`);
      return;
    }
    if (onQuickCreateInformalSupplier) {
      try {
        const created = await onQuickCreateInformalSupplier();
        if (created?.id) {
          setSupplierId(created.id);
          toast.success("Proveedor informal creado y seleccionado");
        }
      } catch (e: any) {
        toast.error(e.message || "No se pudo crear el proveedor informal");
      }
    }
  }

  const updateDoc = (patch: any) => {
    if (error) setError("");
    setDoc((prev: any) => ({ ...prev, ...patch }));
  };

  const duplicatePurchase = useMemo(() => {
    if (!supplierId || !doc.point_of_sale || !doc.document_number) return null;
    const pos = parseInt(String(doc.point_of_sale), 10);
    const num = parseInt(String(doc.document_number), 10);
    if (isNaN(pos) || isNaN(num)) return null;
    return (
      purchases?.find(
        (p: any) =>
          p.supplier_id === supplierId &&
          p.document_type === doc.document_type &&
          Number(p.point_of_sale) === pos &&
          Number(p.document_number) === num &&
          p.status !== "voided"
      ) || null
    );
  }, [supplierId, doc.document_type, doc.point_of_sale, doc.document_number, purchases]);

  // Completa el comprobante con lo que la IA leyó de la foto o el PDF de la factura.
  async function loadInvoice(file: File) {
    if (!isOnline()) { toast.error("Leer la factura con IA necesita internet"); return; }
    setReading(true);
    try {
      const invoice = await readInvoiceWithAi(file);
      const supplier = invoice.supplier_cuit
        ? suppliers.find((s: Supplier) => String(s.cuit || "").replace(/\D/g, "") === invoice.supplier_cuit)
        : null;
      if (supplier) setSupplierId(supplier.id);
      else if (invoice.supplier_name) toast.info(`El proveedor ${invoice.supplier_name}${invoice.supplier_cuit ? ` (CUIT ${invoice.supplier_cuit})` : ""} no está cargado: elegilo o crealo en Proveedores.`);
      setDoc((current: any) => ({
        ...current,
        document_type: "invoice",
        is_internal: false,
        is_fiscal: true,
        letter: invoice.letter ?? current.letter,
        point_of_sale: invoice.point_of_sale ?? current.point_of_sale,
        document_number: invoice.number ?? current.document_number,
        document_date: invoice.date ?? current.document_date,
      }));
      let linked = 0;
      setItems(invoice.items.map((item) => {
        const product = matchInvoiceItem(item, products);
        if (product) linked++;
        return {
          product_id: product?.id,
          description: item.description,
          quantity: String(item.quantity),
          unit_cost: String(item.unit_cost),
          vat_rate: String(item.vat_rate ?? 21),
        };
      }));
      toast.success(`Factura leída: ${invoice.items.length} renglones, ${linked} vinculados a productos. Revisá antes de guardar.`);
    } catch (err: any) {
      toast.error(err?.message || "No se pudo leer la factura");
    } finally {
      setReading(false);
    }
  }

  const totals = useMemo(() => {
    const itemTotals = items.reduce(
      (a, item) => {
        if (!item.description?.trim() || !item.unit_cost) return a;
        const subtotal = multiplyMoney(
          item.unit_cost || "0",
          item.quantity || "0",
        );
        const vat = Math.round((subtotal * Number(item.vat_rate || 0)) / 100);
        return { subtotal: a.subtotal + subtotal, vat: a.vat + vat };
      },
      { subtotal: 0, vat: 0 },
    );
    const other = extraTaxes.reduce(
      (sum, tax) => sum + multiplyMoney(tax.amount || "0", 1),
      0,
    );
    return {
      ...itemTotals,
      other,
      total: itemTotals.subtotal + itemTotals.vat + other,
    };
  }, [items, extraTaxes]);

  const updateItem = (index: number, patch: Partial<PurchaseDraftItem>) =>
    setItems(
      items.map((item, i) => (i === index ? { ...item, ...patch } : item)),
    );

  const removeItem = (index: number) => {
    if (items.length <= 1) {
      setItems([emptyItem()]);
      return;
    }
    setItems(items.filter((_, i) => i !== index));
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Registrar Comprobante de Compra"
      size="xl"
    >
      <div className="space-y-6">
        <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-[#947FF8]/25 bg-[#947FF8]/[0.06] p-4">
          <Sparkles className="w-5 h-5 text-[#947FF8]" />
          <div className="flex-1 min-w-[200px]">
            <p className="text-sm font-semibold text-white">Cargar la factura con IA</p>
            <p className="text-xs text-[#9CA6BA]">Subí una foto o el PDF y se completan proveedor, comprobante y artículos.</p>
          </div>
          <input
            ref={invoiceInput}
            type="file"
            accept="image/*,application/pdf"
            className="hidden"
            onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ""; if (file) loadInvoice(file); }}
          />
          <Button size="sm" onClick={() => invoiceInput.current?.click()} disabled={reading} className="text-xs font-bold">
            {reading ? "Leyendo factura..." : "Subir factura"}
          </Button>
        </div>
        {/* Step 1: Proveedor */}
        <div className="bg-[#0E1629] border border-white/[0.08] rounded-2xl p-4.5 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-bold uppercase tracking-wider text-[#947FF8]">
              1 · Datos del Proveedor
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleQuickInformalSupplier}
                className="text-[11px] font-bold text-amber-400 hover:text-amber-300 bg-amber-500/10 border border-amber-500/25 px-2.5 py-1 rounded-lg transition-colors flex items-center gap-1.5"
                title="Selecciona o crea en 1 clic un proveedor sin CUIT para compras en negro"
              >
                <span>⚡ Proveedor sin CUIT</span>
              </button>
              {onOpenNewSupplier && (
                <button
                  type="button"
                  onClick={onOpenNewSupplier}
                  className="text-[11px] font-bold text-[#947FF8] hover:text-[#B785F3] bg-[#947FF8]/10 border border-[#947FF8]/20 px-2.5 py-1 rounded-lg transition-colors flex items-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Nuevo Proveedor</span>
                </button>
              )}
            </div>
          </div>
          <select
            value={supplierId}
            onChange={(e) => {
              if (error) setError("");
              setSupplierId(e.target.value);
            }}
            className={selectBaseClass}
          >
            <option value="" className="bg-[#0E1629] text-[#FCFCFD]">Seleccionar proveedor...</option>
            {suppliers.map((s: Supplier) => (
              <option key={s.id} value={s.id} className="bg-[#0E1629] text-[#FCFCFD]">
                {s.legal_name || s.name}{s.cuit ? ` · CUIT ${formatCuit(s.cuit)}` : " · (Sin CUIT / Informal)"}
              </option>
            ))}
          </select>
        </div>

        {/* Step 2: Comprobante */}
        <div className="bg-[#0E1629] border border-white/[0.08] rounded-2xl p-4.5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <p className="text-xs font-bold uppercase tracking-wider text-[#947FF8]">
              2 · Datos del Comprobante
            </p>
            {/* Selector de modo informal vs fiscal */}
            <div className="flex items-center gap-1.5 bg-white/[0.04] p-1 rounded-xl border border-white/[0.08]">
              <button
                type="button"
                onClick={() => {
                  updateDoc({
                    document_type: "internal",
                    is_internal: true,
                    is_fiscal: false,
                    letter: "",
                    point_of_sale: "",
                  });
                  setItems((prev) => prev.map((item) => ({ ...item, vat_rate: "0" })));
                }}
                className={cn(
                  "px-3 py-1 rounded-lg text-xs font-semibold transition-all flex items-center gap-1.5",
                  isInformal
                    ? "bg-amber-500/20 text-amber-300 border border-amber-500/40 shadow-sm"
                    : "text-slate-400 hover:text-white"
                )}
              >
                <span>📝 Compra informal / En negro</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  updateDoc({
                    document_type: "invoice",
                    is_internal: false,
                    is_fiscal: true,
                    letter: doc.letter || "A",
                  });
                  setItems((prev) =>
                    prev.map((item) => ({
                      ...item,
                      vat_rate: item.vat_rate === "0" ? "21" : item.vat_rate,
                    }))
                  );
                }}
                className={cn(
                  "px-3 py-1 rounded-lg text-xs font-semibold transition-all flex items-center gap-1.5",
                  !isInformal
                    ? "bg-[#947FF8] text-white shadow-sm"
                    : "text-slate-400 hover:text-white"
                )}
              >
                <span>🧾 Factura Fiscal (A/B/C)</span>
              </button>
            </div>
          </div>

          {isInformal && (
            <div className="p-3 rounded-xl bg-amber-500/[0.08] border border-amber-500/25 text-amber-300 text-xs flex items-center gap-2.5">
              <span className="text-base shrink-0">💡</span>
              <span>
                <b>Modo informal activo:</b> no requiere CUIT, razón social, letra ni punto de venta. Los productos ingresan al stock inmediatamente con su costo al confirmar la operación.
              </span>
            </div>
          )}

          <div className="grid grid-cols-2 md:grid-cols-4 gap-3.5">
            <div className="space-y-1.5">
              <label className="text-sm font-medium text-foreground">Tipo Doc.</label>
              <select
                value={doc.document_type}
                onChange={(e) =>
                  updateDoc({
                    document_type: e.target.value,
                    is_internal: e.target.value === "internal",
                    is_fiscal: e.target.value !== "internal",
                  })
                }
                className={selectBaseClass}
              >
                <option value="internal" className="bg-[#0E1629] text-[#FCFCFD]">Doc. interno (sin CUIT / informal)</option>
                <option value="invoice" className="bg-[#0E1629] text-[#FCFCFD]">Factura fiscal</option>
                <option value="credit_note" className="bg-[#0E1629] text-[#FCFCFD]">Nota de crédito</option>
                <option value="debit_note" className="bg-[#0E1629] text-[#FCFCFD]">Nota de débito</option>
              </select>
            </div>

            <Input
              label="Letra"
              placeholder="A, B, C (opcional)"
              maxLength={1}
              value={doc.letter}
              onChange={(e) =>
                updateDoc({ letter: e.target.value.toUpperCase() })
              }
            />
            <Input
              label="Punto de Venta (opcional)"
              type="number"
              placeholder="Ej. 0001 (opcional)"
              value={doc.point_of_sale}
              onChange={(e) =>
                updateDoc({ point_of_sale: e.target.value })
              }
            />
            <Input
              label="Número (opcional)"
              type="number"
              placeholder="Ej. 12345 (opcional)"
              value={doc.document_number}
              onChange={(e) =>
                updateDoc({ document_number: e.target.value })
              }
            />

            <Input
              label="Fecha Emisión"
              type="date"
              value={doc.document_date}
              onChange={(e) =>
                updateDoc({ document_date: e.target.value })
              }
            />
            <Input
              label="Fecha Vto."
              type="date"
              value={doc.due_date}
              onChange={(e) => updateDoc({ due_date: e.target.value })}
            />

            <div className="space-y-1.5">
              <label className="text-sm font-medium text-foreground">Condición Pago</label>
              <select
                value={doc.payment_condition}
                onChange={(e) =>
                  updateDoc({ payment_condition: e.target.value })
                }
                className={selectBaseClass}
              >
                <option value="account" className="bg-[#0E1629] text-[#FCFCFD]">Cuenta corriente</option>
                <option value="cash" className="bg-[#0E1629] text-[#FCFCFD]">Contado</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label className="text-sm font-medium text-foreground">
                {doc.payment_condition === "cash" ? "Medio de Pago" : "Moneda"}
              </label>
              {doc.payment_condition === "cash" ? (
                <select
                  value={doc.payment_method_id}
                  onChange={(e) =>
                    updateDoc({ payment_method_id: e.target.value })
                  }
                  className={selectBaseClass}
                >
                  <option value="" className="bg-[#0E1629] text-[#FCFCFD]">Seleccionar...</option>
                  {methods.map((m: PaymentMethod) => (
                    <option key={m.id} value={m.id} className="bg-[#0E1629] text-[#FCFCFD]">
                      {m.name}
                    </option>
                  ))}
                </select>
              ) : (
                <Input
                  value={doc.currency}
                  onChange={(e) =>
                    updateDoc({ currency: e.target.value.toUpperCase() })
                  }
                />
              )}
            </div>

            {duplicatePurchase && (
              <div className="col-span-2 md:col-span-4 flex flex-wrap items-center justify-between gap-3 p-3 rounded-xl bg-amber-500/10 border border-amber-500/25 text-amber-300 text-xs">
                <div className="flex items-start gap-2.5">
                  <AlertTriangle className="w-4 h-4 shrink-0 text-amber-400 mt-0.5" />
                  <div className="space-y-0.5">
                    <p className="font-semibold text-amber-200">Comprobante ya registrado previamente</p>
                    <p className="text-amber-300/90 leading-relaxed">
                      Ya existe un comprobante con PV <strong>{doc.point_of_sale}</strong> y N° <strong>{doc.document_number}</strong> para este proveedor ({duplicatePurchase.document_date}).
                    </p>
                  </div>
                </div>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => updateDoc({ point_of_sale: "", document_number: "" })}
                  className="text-xs bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 border-amber-500/30 font-semibold"
                >
                  Guardar sin número (S/N)
                </Button>
              </div>
            )}
          </div>
        </div>

        {/* Step 3: Detalle de Items */}
        <div className="bg-[#0E1629] border border-white/[0.08] rounded-2xl p-4.5 space-y-3">
          <div className="flex items-center justify-between">
            <p className="text-xs font-bold uppercase tracking-wider text-[#947FF8]">
              3 · Detalle de Artículos e IVA
            </p>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => setItems([...items, createEmptyItem()])}
              className="text-xs font-bold"
            >
              <Plus className="w-3.5 h-3.5 mr-1" /> Agregar Fila
            </Button>
          </div>

          <div className="space-y-2.5">
            {/* Table Header Row */}
            <div className="hidden md:grid md:grid-cols-[1.5fr_1fr_90px_120px_90px_36px] gap-2.5 px-3 text-[11px] font-bold uppercase tracking-wider text-[#9CA6BA]">
              <span>Descripción / Producto</span>
              <span>Concepto</span>
              <span>Cant.</span>
              <span>Costo Unit.</span>
              <span>Alíc. IVA</span>
              <span></span>
            </div>

            {items.map((item, index) => {
              const linkedProduct = item.product_id
                ? products.find((p: any) => p.id === item.product_id)
                : null;
              return (
                <div
                  key={index}
                  className="grid grid-cols-2 md:grid-cols-[1.5fr_1fr_90px_120px_90px_36px] gap-2.5 p-3 rounded-xl bg-white/[0.02] border border-white/[0.06] items-start"
                >
                  <div className="col-span-2 md:col-span-1">
                    <ProductSearchInput
                      value={item.description}
                      products={products}
                      onChange={(text) =>
                        updateItem(index, { description: text, product_id: undefined })
                      }
                      onSelect={(product) => {
                        updateItem(index, {
                          product_id: product.id,
                          description: product.name,
                          unit_cost: item.unit_cost || (Number(product.purchase_price) > 0 ? String(product.purchase_price) : ""),
                        });
                        if (index === items.length - 1) {
                          setItems((prev) => [...prev, createEmptyItem()]);
                        }
                      }}
                    />
                    {item.product_id && (
                      <div className="mt-1.5 flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-emerald-500/10 border border-emerald-500/20 text-[11px] text-emerald-300 font-medium w-fit max-w-full">
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-emerald-400" />
                        <span className="truncate">
                          Catálogo: {linkedProduct?.name ?? "vinculado"}
                        </span>
                      </div>
                    )}
                  </div>
                  <div>
                    <select
                      value={item.concept_id || ""}
                      onChange={(e) =>
                        updateItem(index, { concept_id: e.target.value })
                      }
                      className={selectBaseClass}
                    >
                      <option value="" className="bg-[#0E1629] text-[#FCFCFD]">Concepto...</option>
                      {concepts.map((c: PurchaseConcept) => (
                        <option key={c.id} value={c.id} className="bg-[#0E1629] text-[#FCFCFD]">
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <Input
                      type="number"
                      step="0.001"
                      placeholder="1"
                      value={item.quantity}
                      onChange={(e) =>
                        updateItem(index, { quantity: e.target.value })
                      }
                    />
                  </div>
                  <div>
                    <Input
                      type="number"
                      step="0.01"
                      placeholder="$0.00"
                      value={item.unit_cost}
                      onChange={(e) =>
                        updateItem(index, { unit_cost: e.target.value })
                      }
                    />
                  </div>
                  <div>
                    <select
                      value={item.vat_rate}
                      onChange={(e) =>
                        updateItem(index, { vat_rate: e.target.value })
                      }
                      className={selectBaseClass}
                    >
                      {taxes
                        .filter((t: TaxType) => t.kind === "vat")
                        .map((t: TaxType) => (
                          <option key={t.id} value={t.rate || 0} className="bg-[#0E1629] text-[#FCFCFD]">
                            {t.rate}%
                          </option>
                        ))}
                    </select>
                  </div>
                  <div className="flex justify-end h-11 items-center">
                    <button
                      type="button"
                      onClick={() => removeItem(index)}
                      className="w-8 h-8 rounded-lg flex items-center justify-center text-[#9CA6BA] hover:text-rose-400 hover:bg-rose-500/10 transition-colors"
                      title="Eliminar fila"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Footer & Totals */}
        <div className="grid md:grid-cols-[1fr_260px] gap-4 items-end bg-[#0E1629] border border-white/[0.08] rounded-2xl p-4.5">
          <div>
            <Input
              label="Observaciones"
              value={doc.notes}
              onChange={(e) => updateDoc({ notes: e.target.value })}
              placeholder="Notas internas de la operación..."
            />
            <label className="flex items-center gap-2 text-xs text-[#9CA6BA] mt-3 cursor-pointer">
              <input
                type="checkbox"
                checked={updateStock}
                onChange={(e) => setUpdateStock(e.target.checked)}
                className="rounded border-white/20"
              />{" "}
              <span>Ingresar automáticamente al stock los ítems vinculados a catálogo</span>
            </label>
            {updateStock && items.some((i) => i.description?.trim() && i.unit_cost && !i.product_id) && (
              <p className="mt-2 text-[11px] text-amber-300">
                Hay renglones sin producto del catálogo: al confirmar se crean como productos nuevos y suman stock. Si ya existe, elegilo de la lista que aparece al escribir.
              </p>
            )}
          </div>

          <div className="text-right p-3 rounded-xl bg-white/[0.02] border border-white/[0.06]">
            <p className="text-xs text-[#9CA6BA] font-mono">
              Neto {formatCurrency(totals.subtotal / 100)} · IVA {formatCurrency(totals.vat / 100)}
            </p>
            <p className="text-2xl font-bold text-[#FCFCFD] font-mono tabular-nums mt-1">
              {formatCurrency(totals.total / 100)}
            </p>
          </div>
        </div>

        {(error || duplicatePurchase) && (
          <div className="flex items-start gap-3 p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/25 text-rose-300 text-xs">
            <AlertCircle className="w-4 h-4 shrink-0 text-rose-400 mt-0.5" />
            <div className="space-y-1">
              <p className="font-semibold text-rose-200">
                {(error.includes("ya fue registrado") || duplicatePurchase)
                  ? "Este comprobante ya fue registrado para este proveedor"
                  : "No se pudo registrar el comprobante"}
              </p>
              <p className="text-rose-300/90 leading-relaxed">
                {(error.includes("ya fue registrado") || duplicatePurchase)
                  ? `Ya existe un comprobante con Punto de Venta ${doc.point_of_sale || "---"} y Número ${doc.document_number || "---"} asociado a este proveedor. Verificá y modificá la numeración en el Paso 2 para continuar.`
                  : error}
              </p>
            </div>
          </div>
        )}

        <div className="flex justify-end gap-2.5 pt-2">
          <Button variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button
            className="gradient-cajago-btn font-bold text-xs shadow-md"
            disabled={
              saving ||
              !supplierId ||
              Boolean(duplicatePurchase) ||
              items.filter((i) => i.description?.trim() && i.unit_cost).length === 0 ||
              (doc.payment_condition === "cash" && !doc.payment_method_id)
            }
            onClick={async () => {
              setSaving(true);
              setError("");
              try {
                // Si escribió el nombre exacto de un producto sin elegirlo de la lista, se vincula solo
                // para que el stock sí se cargue.
                const normName = (t: string) => t.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/\s+/g, " ").trim();
                const validItems = items
                  .filter((i) => i.description?.trim() && i.unit_cost)
                  .map((i) => {
                    if (i.product_id) return i;
                    const hits = products.filter((p: any) => normName(p.name) === normName(i.description));
                    return hits.length === 1 ? { ...i, product_id: hits[0].id } : i;
                  });
                // Renglones sin producto del catálogo: se crean como productos nuevos para que sumen stock.
                let finalItems = validItems;
                if (updateStock && doc.document_type !== "credit_note") {
                  const unlinked = validItems.filter((i) => !i.product_id);
                  if (unlinked.length > 0) {
                    const names = unlinked.map((i) => `• ${i.description.trim()}`).join("\n");
                    if (!confirm(`Estos artículos no están en tu catálogo:\n${names}\n\nSe van a crear como productos nuevos (precio de venta = costo, lo podés cambiar en Productos) y se les suma el stock comprado. ¿Continuar?`)) {
                      setSaving(false);
                      return;
                    }
                    const businessId = useAuthStore.getState().profile!.business_id;
                    finalItems = await Promise.all(
                      validItems.map(async (i) => {
                        if (i.product_id) return i;
                        const id = crypto.randomUUID();
                        const cost = Number(i.unit_cost) || 0;
                        const row = {
                          id,
                          name: i.description.trim(),
                          sale_price: cost,
                          purchase_price: cost,
                          avg_cost: cost,
                          stock: 0,
                          stock_min: 3,
                          unit: "u",
                          active: true,
                          created_at: new Date().toISOString(),
                        };
                        await syncEngine.createRow("products", businessId, row);
                        // Con conexión se sube ya mismo: la compra necesita que el producto exista en el servidor.
                        if (isOnline()) {
                          await supabase.from("products").upsert({ ...row, business_id: businessId } as any, { onConflict: "id" });
                        }
                        return { ...i, product_id: id };
                      })
                    );
                  }
                }
                await onSave({ supplierId, document: doc, items: finalItems, updateStock });
              } catch (e: any) {
                setError(e.message);
              } finally {
                setSaving(false);
              }
            }}
          >
            {saving ? "Confirmando..." : "Confirmar Operación"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function PaymentForm({
  open,
  suppliers,
  purchases,
  methods,
  onClose,
  onSave,
}: any) {
  const [supplierId, setSupplierId] = useState(""),
    [purchaseId, setPurchaseId] = useState(""),
    [amount, setAmount] = useState(""),
    [methodId, setMethodId] = useState(""),
    [notes, setNotes] = useState(""),
    [saving, setSaving] = useState(false),
    [error, setError] = useState("");

  const pending = purchases.filter(
    (p: PurchaseDocument) =>
      p.supplier_id === supplierId && Number(p.balance_due) > 0,
  );

  return (
    <Modal open={open} onClose={onClose} title="Registrar Pago a Proveedor" size="md">
      <div className="space-y-4">
        <div>
          <label className="text-xs font-semibold text-[#9CA6BA] block mb-1.5">Proveedor</label>
          <select
            value={supplierId}
            onChange={(e) => {
              setSupplierId(e.target.value);
              setPurchaseId("");
            }}
            className="w-full h-11 rounded-xl bg-[#0E1629] text-[#FCFCFD] border border-white/[0.08] px-3.5 text-xs focus:outline-none focus:ring-1 focus:ring-[#947FF8]"
          >
            <option value="" className="bg-[#0E1629] text-[#FCFCFD]">Seleccionar proveedor...</option>
            {suppliers.map((s: Supplier) => (
              <option key={s.id} value={s.id} className="bg-[#0E1629] text-[#FCFCFD]">
                {s.legal_name || s.name}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="text-xs font-semibold text-[#9CA6BA] block mb-1.5">Comprobante a Imputar (Opcional)</label>
          <select
            value={purchaseId}
            onChange={(e) => {
              setPurchaseId(e.target.value);
              const p = pending.find(
                (row: PurchaseDocument) => row.id === e.target.value,
              );
              if (p) setAmount(String(p.balance_due));
            }}
            className="w-full h-11 rounded-xl bg-[#0E1629] text-[#FCFCFD] border border-white/[0.08] px-3.5 text-xs focus:outline-none focus:ring-1 focus:ring-[#947FF8]"
          >
            <option value="" className="bg-[#0E1629] text-[#FCFCFD]">Sin imputar a comprobante específico</option>
            {pending.map((p: PurchaseDocument) => (
              <option key={p.id} value={p.id} className="bg-[#0E1629] text-[#FCFCFD]">
                {p.document_type.toUpperCase()} {p.point_of_sale || p.document_number ? `${p.point_of_sale ? String(p.point_of_sale).padStart(4, "0") + "-" : ""}${p.document_number}` : `S/N (${p.document_date})`} · Saldo pendiente: {formatCurrency(Number(p.balance_due))}
              </option>
            ))}
          </select>
        </div>

        <Input
          label="Importe del Pago *"
          type="number"
          step="0.01"
          placeholder="0.00"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          required
        />

        <div>
          <label className="text-xs font-semibold text-[#9CA6BA] block mb-1.5">Medio de Pago *</label>
          <select
            value={methodId}
            onChange={(e) => setMethodId(e.target.value)}
            className="w-full h-11 rounded-xl bg-[#0E1629] text-[#FCFCFD] border border-white/[0.08] px-3.5 text-xs focus:outline-none focus:ring-1 focus:ring-[#947FF8]"
          >
            <option value="" className="bg-[#0E1629] text-[#FCFCFD]">Seleccionar medio...</option>
            {methods.map((m: PaymentMethod) => (
              <option key={m.id} value={m.id} className="bg-[#0E1629] text-[#FCFCFD]">
                {m.name}
              </option>
            ))}
          </select>
        </div>

        <Input
          label="Observación"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder="Número de transferencia, cheque o referencia..."
        />

        {error && (
          <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/25 text-rose-400 text-xs">
            {error}
          </div>
        )}

        <div className="flex justify-end gap-2.5 pt-2">
          <Button variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button
            className="gradient-cajago-btn font-bold text-xs shadow-md"
            disabled={saving || !supplierId || !amount || !methodId}
            onClick={async () => {
              setSaving(true);
              setError("");
              try {
                await onSave({
                  supplierId,
                  purchaseId,
                  amount,
                  date: new Date().toISOString().slice(0, 10),
                  paymentMethodId: methodId,
                  notes,
                });
              } catch (e: any) {
                setError(e.message);
              } finally {
                setSaving(false);
              }
            }}
          >
            {saving ? "Registrando..." : "Registrar Pago"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function LedgerModal({
  supplier,
  movements,
  onClose,
}: {
  supplier: Supplier | null;
  movements: SupplierLedgerMovement[];
  onClose: () => void;
}) {
  let balance = 0;
  const chronological = [...movements]
    .reverse()
    .map((m) => ({
      ...m,
      balance: (balance += Number(m.debit) - Number(m.credit)),
    }))
    .reverse();

  return (
    <Modal
      open={!!supplier}
      onClose={onClose}
      title={`Cuenta Corriente · ${supplier?.legal_name || supplier?.name}`}
      size="lg"
    >
      <div className="overflow-x-auto rounded-2xl border border-white/[0.08] bg-[#0E1629] shadow-xl">
        <table className="w-full text-left text-xs">
          <thead className="bg-white/[0.03] border-b border-white/[0.06] text-[11px] font-bold uppercase tracking-wider text-[#9CA6BA]">
            <tr>
              <th className="px-4 py-3">Fecha</th>
              <th className="px-4 py-3">Concepto</th>
              <th className="px-4 py-3 text-right">Debe / Haber</th>
              <th className="px-4 py-3 text-right">Saldo Acumulado</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/[0.04]">
            {chronological.map((m) => (
              <tr key={m.id} className="hover:bg-white/[0.02] transition-colors">
                <td className="px-4 py-3 text-[#9CA6BA] font-mono whitespace-nowrap">
                  {new Date(m.occurred_at).toLocaleDateString("es-AR")}
                </td>
                <td className="px-4 py-3 font-medium text-[#FCFCFD]">
                  {m.description || m.movement_type}
                </td>
                <td
                  className={cn(
                    "px-4 py-3 text-right font-mono font-bold tabular-nums",
                    Number(m.debit) ? "text-amber-400" : "text-emerald-400"
                  )}
                >
                  {Number(m.debit)
                    ? `+${formatCurrency(Number(m.debit))}`
                    : `-${formatCurrency(Number(m.credit))}`}
                </td>
                <td className="px-4 py-3 text-right font-mono font-bold text-[#FCFCFD] tabular-nums">
                  {formatCurrency(m.balance)}
                </td>
              </tr>
            ))}
            {!movements.length && (
              <tr>
                <td colSpan={4} className="px-4 py-12 text-center text-[#9CA6BA]/60 text-xs">
                  Sin movimientos registrados en la cuenta corriente
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </Modal>
  );
}
