import { useEffect } from "react";
import { BrowserRouter, Navigate, NavLink, Route, Routes, useLocation, useNavigate } from "react-router";
import { JobFlow } from "./engineer/JobFlow";
import { Today } from "./engineer/Today";
import { DataBrowser } from "./pages/DataBrowser";
import { ImportDetail, Imports } from "./dataio/Imports";
import { Exports } from "./dataio/Exports";
import { Access } from "./access/Access";
import { Registry } from "./registry/Registry";
import { Segments } from "./segments/Segments";
import { ManagerHome } from "./manager/Home";
import { InvoiceView } from "./manager/InvoiceView";
import { SiteRecord } from "./manager/SiteRecord";
import { Board } from "./board/Board";
import { InvoiceRecord, JobRecord } from "./records/Records";
import { Balances } from "./ledger/Balances";
import { FinanceRecord } from "./records/FinanceRecord";
import { Auditor } from "./auditor/Auditor";
import { EvidencePack } from "./auditor/Pack";
import { BuildingView } from "./building/BuildingView";
import { DemoOverlay, SettingsButton } from "./settings/Settings";
import { ModuleGate, useModules, type ModuleKey } from "./modules";
import { Mark } from "./brand/Logo";
import { BRAND } from "./brand/mark";
import { EntitySwitcher, useEntity } from "./entity";

/** Screens that follow the company switcher. */
/** Records that name their own company, reached from Data IO. */
const FINANCE_RECORD = /^\/records\/(purchase-invoices|journals)\//;
export const ENTITY_SCREENS = ["/manager", "/board", "/auditor", "/records"];
import { BrandPage } from "./brand/BrandPage";
import { FleetHome } from "./fleet/FleetHome";
import { RecoveryPage } from "./fleet/Recovery";
import { GatePassPage } from "./fleet/Gate";
import { VanPage } from "./fleet/VanPage";
import { MyVan } from "./engineer/MyVan";
import { VanCheck } from "./engineer/VanCheck";
import { Handover } from "./engineer/Handover";
import { PhotoCheck } from "./engineer/PhotoCheck";

/** The role switcher. A role whose module is switched off is hidden (Data is the shared base and always shown). */
const ALL_ROLES: { path: string; label: string; module?: ModuleKey }[] = [
  { path: "/engineer", label: "Engineer", module: "engineer" },
  { path: "/manager", label: "Client manager", module: "manager" },
  { path: "/board", label: "Board", module: "board" },
  { path: "/auditor", label: "Auditor", module: "assurance" },
  { path: "/fleet", label: "Fleet", module: "fleet" },
  { path: "/data", label: "Data" },
];

function Header() {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const modules = useModules();
  const entity = useEntity();
  const entityScreen = ENTITY_SCREENS.some((p) => pathname.startsWith(p)) && !FINANCE_RECORD.test(pathname);
  const ROLES = ALL_ROLES.filter((r) => !r.module || modules?.find((m) => m.key === r.module)?.enabled !== false);
  const matched = pathname.startsWith("/brand") ? "" : pathname.startsWith("/sites/") ? (search.includes("as=engineer") ? "/engineer" : "/manager")
    : FINANCE_RECORD.test(pathname) ? "/data" : pathname.startsWith("/records/") ? "/board" : ALL_ROLES.find((r) => pathname.startsWith(r.path))?.path ?? "/engineer";
  const active = ROLES.some((r) => r.path === matched) ? matched : "";
  return (
    <header className="sticky top-0 z-30 border-b border-ink-700/60 bg-ink-950/85 backdrop-blur print:hidden">
      <div className="mx-auto flex h-16 max-w-[1600px] items-center gap-3 px-4 sm:px-6">
        <NavLink to="/engineer" className="flex min-h-11 min-w-11 items-center gap-2.5" aria-label="Northgate FM home">
          <Mark size={32} />
          {/* Phones show the mark alone; wider screens add the wordmark. */}
          <span className="hidden text-[17px] leading-none font-extrabold tracking-[0.01em] uppercase sm:inline">Northgate <span className="text-teal-400">FM</span></span>
          {entityScreen && entity === "NGFM-IE" && (
            <span className="hidden rounded-[0.3em] px-[0.6em] py-[0.2em] text-[10px] font-bold tracking-[0.2em] text-white uppercase lg:inline" style={{ background: BRAND.liffey }} data-testid="ireland-tag">Ireland</span>
          )}
        </NavLink>
        {/* Phone: compact picker. Tablet and laptop: segmented control. */}
        <label className="ml-auto md:hidden">
          <span className="sr-only">Role</span>
          <select value={active} onChange={(e) => navigate(e.target.value)} className="min-h-11 rounded-full border border-ink-700 bg-ink-900 px-3 text-sm">
            {!active && <option value="" disabled>Role</option>}
            {ROLES.map((r) => <option key={r.path} value={r.path}>{r.label}</option>)}
          </select>
        </label>
        <nav className="ml-auto hidden rounded-full border border-ink-700 bg-ink-900 p-1 md:flex" aria-label="Role switcher">
          {ROLES.map((r) => (
            <NavLink key={r.path} to={r.path}
              className={`flex min-h-11 items-center rounded-full px-4 text-sm transition duration-200 ${active === r.path ? "bg-ink-700 text-teal-400" : "text-mist-300 hover:text-mist-100"}`}>
              {r.label}
            </NavLink>
          ))}
        </nav>
        {entityScreen && <EntitySwitcher className="hidden lg:flex" />}
        <SettingsButton />
      </div>
    </header>
  );
}

/** The first role whose module is on (the engineer screen, unless it is switched off). */
function FirstRole() {
  const modules = useModules();
  if (!modules) return null;
  const first = ALL_ROLES.find((r) => !r.module || modules.find((m) => m.key === r.module)?.enabled !== false);
  return <Navigate to={first?.path ?? "/data"} replace />;
}

/** Each screen fades in when the route changes; scroll returns to the top. Each module's screens sit in a ModuleGate. */
function Screens() {
  const location = useLocation();
  useEffect(() => { window.scrollTo({ top: 0 }); }, [location.pathname]);
  return (
    <div key={location.pathname} className="animate-[fade-in_.28s_var(--ease-calm)]">
      <Routes location={location}>
        <Route path="/" element={<FirstRole />} />
        <Route path="/engineer" element={<ModuleGate module="engineer"><Today /></ModuleGate>} />
        <Route path="/engineer/jobs/:id" element={<ModuleGate module="engineer"><JobFlow /></ModuleGate>} />
        <Route path="/engineer/van" element={<ModuleGate module="engineer"><ModuleGate module="fleet"><MyVan /></ModuleGate></ModuleGate>} />
        <Route path="/engineer/van/handover" element={<ModuleGate module="engineer"><ModuleGate module="fleet"><Handover /></ModuleGate></ModuleGate>} />
        <Route path="/engineer/van/photos" element={<ModuleGate module="engineer"><ModuleGate module="fleet"><PhotoCheck /></ModuleGate></ModuleGate>} />
        <Route path="/engineer/van/check" element={<ModuleGate module="engineer"><ModuleGate module="fleet"><VanCheck /></ModuleGate></ModuleGate>} />
        <Route path="/manager" element={<ModuleGate module="manager"><ManagerHome /></ModuleGate>} />
        <Route path="/manager/invoices/:id" element={<ModuleGate module="manager"><InvoiceView /></ModuleGate>} />
        <Route path="/manager/sites/:id" element={<ModuleGate module="manager"><SiteRecord /></ModuleGate>} />
        <Route path="/board" element={<ModuleGate module="board"><Board /></ModuleGate>} />
        {/* Read-only records are the shared base: other modules link to them, so they are never switched off. */}
        <Route path="/records/jobs/:ref" element={<JobRecord />} />
        <Route path="/records/purchase-invoices/:number" element={<FinanceRecord kind="purchase-invoices" />} />
        <Route path="/records/journals/:number" element={<FinanceRecord kind="journals" />} />
        <Route path="/records/invoices/:number" element={<InvoiceRecord />} />
        <Route path="/auditor" element={<ModuleGate module="assurance"><Auditor /></ModuleGate>} />
        <Route path="/auditor/packs/:number" element={<ModuleGate module="assurance"><EvidencePack /></ModuleGate>} />
        <Route path="/sites/:id" element={<ModuleGate module="building"><BuildingView /></ModuleGate>} />
        <Route path="/fleet" element={<ModuleGate module="fleet"><FleetHome /></ModuleGate>} />
        <Route path="/fleet/vans/:id" element={<ModuleGate module="fleet"><VanPage /></ModuleGate>} />
        <Route path="/fleet/recovery/:id" element={<ModuleGate module="fleet"><RecoveryPage /></ModuleGate>} />
        <Route path="/fleet/gate/:id" element={<ModuleGate module="fleet"><GatePassPage /></ModuleGate>} />
        <Route path="/data" element={<DataBrowser />} />
        <Route path="/data/access" element={<Access />} />
        <Route path="/data/balances" element={<Balances />} />
        <Route path="/data/registry" element={<Registry />} />
        <Route path="/data/segments" element={<Segments />} />
        <Route path="/data/imports" element={<ModuleGate module="dataio"><Imports /></ModuleGate>} />
        <Route path="/data/exports" element={<ModuleGate module="dataio"><Exports /></ModuleGate>} />
        <Route path="/data/imports/:id" element={<ModuleGate module="dataio"><ImportDetail /></ModuleGate>} />
        <Route path="/brand" element={<BrandPage />} />
        <Route path="*" element={<FirstRole />} />
      </Routes>
    </div>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <div className="min-h-dvh">
        <Header />
        <Screens />
        <DemoOverlay />
      </div>
    </BrowserRouter>
  );
}
