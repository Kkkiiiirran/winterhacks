import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type FormEvent,
  type ReactNode,
} from "react";
import type { ActivityEntry, Claim, ItemType, ShelterNeed, Suggestion, UncoveredNeed } from "@blanket-run/core";
import {
  SHELTERS,
  checkpointLabel,
  colorLabel,
  deliverQuantity,
  formatItemQuantity,
  formatRupees,
  hasPendingReturn,
  inventoryList,
  normalizeItemName,
  publicNeedPath,
} from "@blanket-run/core";
import {
  addStock,
  advanceClaim,
  cancelClaim,
  claimRun,
  confirmReturn,
  createNeed,
  deliverClaim,
  fetchActivity,
  fetchBoard,
  fetchDropCodes,
  fetchPrices,
  openAppeal,
  reissueDropCode,
  updateNeed,
  updatePrice,
  type Alert,
  type Board,
  type DropCode,
  type UnitPrice,
} from "./api";
import { DropCodeDialog } from "./DropCodeDialog";
import { AnimatedNumber, LoadingBar, Skeleton, Spinner, ToastStack, useToasts } from "./feedback";
import { MapView } from "./MapView";
import { PublicAppealPage, PublicNeedPage, publicRoute } from "./PublicPages";
import { ShareButtons } from "./ShareButton";
import { HomeMoments, HomeRoles, type Role } from "./Welcome";
import { AuthPage } from "./AuthPages";
import {
  ROLE_NAMES,
  currentSession,
  loadSession,
  saveSession,
  signOut as endSession,
  type AccountRole,
  type Session,
} from "./auth";
import {
  ActivityIcon,
  ArrowRightIcon,
  BoxIcon,
  CalendarIcon,
  CheckCircleIcon,
  CheckIcon,
  ClockIcon,
  CopyIcon,
  FlagIcon,
  FlameIcon,
  GiftIcon,
  GridIcon,
  HandHeartIcon,
  HeartIcon,
  HomeHeartIcon,
  HomeIcon,
  InfoIcon,
  ListIcon,
  LockIcon,
  MapPinIcon,
  MinusIcon,
  PencilIcon,
  PeopleIcon,
  PlusIcon,
  QrIcon,
  RefreshIcon,
  ReturnIcon,
  RupeeIcon,
  SendIcon,
  SparkleIcon,
  SwapIcon,
  TagIcon,
  TruckIcon,
  XIcon,
} from "./icons";

type IconType = ComponentType<{ size?: number; className?: string }>;

const roles: Array<{ id: Role; label: string; icon: IconType }> = [
  { id: "board", label: "Shared board", icon: GridIcon },
  { id: "coordinator", label: "Shelter", icon: HomeHeartIcon },
  { id: "shelter", label: "Shelter", icon: HomeHeartIcon },
  { id: "volunteer", label: "Volunteer", icon: HandHeartIcon },
];

const roleTabLabels: Record<Role, string> = {
  board: "Board",
  coordinator: "Shelter",
  shelter: "Shelter",
  volunteer: "Volunteer",
};

function itemLabel(itemType: ItemType, qty: number, itemName?: string) {
  return formatItemQuantity(itemType, qty, itemName);
}

function knownItemNames(board: Board | null): string[] {
  const names = new Map<string, string>();
  for (const point of board?.points ?? []) {
    for (const entry of inventoryList(point.inventory ?? {})) {
      if (!names.has(entry.itemType)) names.set(entry.itemType, entry.itemName);
    }
  }
  for (const need of board?.needs ?? []) {
    const key = normalizeItemName(need.itemType);
    if (!names.has(key)) names.set(key, need.itemName || need.itemType);
  }
  return [...names.values()].sort((a, b) => a.localeCompare(b));
}

function ItemNameOptions({ id, names }: { id: string; names: string[] }) {
  return (
    <datalist id={id}>
      {names.map((name) => (
        <option key={name} value={name} />
      ))}
    </datalist>
  );
}

function formatTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString();
}

function formatShortTime(value?: string) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

function greeting() {
  const hour = new Date().getHours();
  if (hour < 12) return "Good morning";
  if (hour < 17) return "Good afternoon";
  return "Good evening";
}

function scrollToSection(id: string) {
  const target = document.getElementById(id);
  if (!target) return;
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  target.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
  target.classList.remove("section-flash");
  void target.offsetWidth;
  target.classList.add("section-flash");
}

export function App() {
  const route = publicRoute(window.location.pathname);
  if (route?.kind === "need") return <PublicNeedPage needId={route.needId} />;
  if (route?.kind === "appeal") return <PublicAppealPage needId={route.needId} />;
  return <MainApp />;
}

function alertTextFor(board: Board | null, needId: string, fallback: string) {
  return board?.alerts?.find((alert) => alert.needId === needId)?.text ?? fallback;
}

type Notify = {
  saved: (message: string) => Promise<void>;
  error: (message: string | null) => void;
};

function MainApp() {
  const [session, setSession] = useState<Session | null>(() => loadSession());
  const [view, setView] = useState<Role | null>("board");
  const [authRole, setAuthRole] = useState<AccountRole | null>(null);
  const role = view;
  const [board, setBoard] = useState<Board | null>(null);
  const [activity, setActivity] = useState<ActivityEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [pendingScroll, setPendingScroll] = useState<string | null>(null);
  const { toasts, push, dismiss } = useToasts();

  const account = session?.account ?? null;

  useEffect(() => {
    try {
      window.localStorage.removeItem("donazon-role");
    } catch {
      // The old role choice is ignored either way.
    }
    let active = true;
    if (loadSession()) {
      void currentSession().then((next) => {
        if (!active) return;
        setSession(next);
        if (!next) {
          setView((current) => (current && current !== "board" ? "board" : current));
        }
      });
    }
    return () => {
      active = false;
    };
  }, []);

  function openView(next: Role) {
    if (next === "shelter") next = "coordinator";
    if (next !== "board") {
      const allowed = account && (account.role === next || (next === "coordinator" && account.role === "shelter"));
      if (!allowed) {
        setAuthRole(next);
        setView(null);
        window.scrollTo({ top: 0 });
        return;
      }
    }
    setAuthRole(null);
    setView(next);
    window.scrollTo({ top: 0 });
  }

  function chooseRole(next: Role) {
    openView(next);
  }

  function openAccountRole(next: AccountRole) {
    if (next === "shelter") next = "coordinator";
    if (account?.role === next || (next === "coordinator" && account?.role === "shelter")) {
      openView(next);
      return;
    }
    setAuthRole(next);
    setView(null);
    window.scrollTo({ top: 0 });
  }

  function returnToWelcome() {
    setView("board");
    setAuthRole(null);
    window.scrollTo({ top: 0 });
  }

  function signedIn(next: Session) {
    saveSession(next);
    setSession(next);
    setAuthRole(null);
    setView(next.account.role === "shelter" ? "coordinator" : next.account.role);
    window.scrollTo({ top: 0 });
  }

  async function signOut() {
    await endSession();
    setSession(null);
    setAuthRole(null);
    setView("board");
    window.scrollTo({ top: 0 });
  }

  const loadSequence = useRef(0);

  const load = useCallback(async () => {
    const sequence = ++loadSequence.current;
    setRefreshing(true);
    try {
      const nextBoard = await fetchBoard();
      let nextActivity: ActivityEntry[] = [];
      if (account?.role === "shelter" || account?.role === "coordinator") {
        try {
          nextActivity = (await fetchActivity()).activity;
        } catch {
          nextActivity = [];
        }
      }
      if (sequence !== loadSequence.current) return;
      setBoard(nextBoard);
      setActivity(nextActivity);
    } catch (err) {
      push("bad", err instanceof Error ? err.message : "Could not load the board.", "Could not load the board");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [push, account?.role]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!pendingScroll || !role) return;
    const id = pendingScroll;
    const timer = window.setTimeout(() => {
      scrollToSection(id);
      setPendingScroll(null);
    }, 120);
    return () => window.clearTimeout(timer);
  }, [pendingScroll, role, board]);

  const notify: Notify = useMemo(
    () => ({
      saved: async (message: string) => {
        push("ok", message);
        await load();
      },
      error: (message: string | null) => {
        if (message) push("bad", message);
      },
    }),
    [load, push],
  );

  function openDonor() {
    if (role !== "board") openView("board");
    setPendingScroll("shareable-alerts");
  }

  if (authRole) {
    return (
      <AuthPage
        key={authRole}
        initialRole={authRole}
        onSignedIn={signedIn}
        onBack={returnToWelcome}
        onBoard={() => openView("board")}
      />
    );
  }

  if (!role || (role !== "board" && (!account || (account.role !== role && !(role === "coordinator" && account.role === "shelter"))))) {
    return (
      <AuthPage
        initialRole="volunteer"
        onSignedIn={signedIn}
        onBack={returnToWelcome}
        onBoard={() => openView("board")}
      />
    );
  }

  return (
    <div className={`app-shell role-shell-${role}`}>
      <LoadingBar active={loading || refreshing} />
      <Sidebar
        role={role}
        onRole={chooseRole}
        onWelcome={returnToWelcome}
        onScroll={scrollToSection}
        accountRole={account?.role ?? null}
        onSignOut={() => void signOut()}
      />
      <div className="app-main">
        <TopBar
          role={role}
          account={account}
          onAccountRole={openAccountRole}
          onBoard={() => openView("board")}
          onDonor={openDonor}
          onWelcome={returnToWelcome}
          onSignOut={() => void signOut()}
          board={board}
        />
        <main className="content page-enter" key={role}>
          {role === "board" && <HomeRoles onChoose={openAccountRole} accountRole={account?.role} />}
          {role === "board" && (
            <PageHeading
              title={`${greeting()}, Community`}
              emoji="👋"
              subtitle="Here's what's happening across our shared board."
              actions={
                <>
                  <span className="date-chip">
                    <CalendarIcon size={17} />
                    {new Date().toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" })}
                  </span>
                  <button type="button" className="pink-button" onClick={() => scrollToSection("shareable-alerts")}>
                    <ShareIconInline />
                    Share Board
                  </button>
                </>
              }
            />
          )}
          {role === "coordinator" && board && (
            <>
              <CoordinatorDesk board={board} notify={notify} loadBoard={load} />
              <ShelterDesk board={board} notify={notify} loadBoard={load} activity={activity} />
            </>
          )}
          {role === "shelter" && board && (
            <>
              <CoordinatorDesk board={board} notify={notify} loadBoard={load} />
              <ShelterDesk board={board} notify={notify} loadBoard={load} activity={activity} />
            </>
          )}
          {role === "volunteer" && (
            <VolunteerDesk
              board={board}
              loading={loading}
              notify={notify}
              onConflict={load}
              onSwitchRole={chooseRole}
              accountName={account?.name ?? "Volunteer"}
            />
          )}
          {role !== "board" && !board && loading && (
            <section className="panel">
              <Skeleton lines={5} />
            </section>
          )}
          {role === "board" && (
            <BoardView
              board={board}
              loading={loading}
              onRefresh={load}
              refreshing={refreshing}
              onVolunteer={() => openAccountRole("volunteer")}
            />
          )}
          {role === "board" && <HomeMoments />}
        </main>
        <footer className="app-footer">
          <span>Thank you for helping with Donazon.</span>
          <HeartIcon size={15} />
          <span>Together, we deliver hope.</span>
        </footer>
      </div>
      <ToastStack toasts={toasts} onDismiss={dismiss} />
    </div>
  );
}

function ShareIconInline() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="18" cy="5" r="2.7" />
      <circle cx="6" cy="12" r="2.7" />
      <circle cx="18" cy="19" r="2.7" />
      <path d="m8.4 10.7 7.2-4.4M8.4 13.3l7.2 4.4" />
    </svg>
  );
}

function PageHeading({
  title,
  emoji,
  subtitle,
  actions,
}: {
  title: string;
  emoji?: string;
  subtitle: string;
  actions?: ReactNode;
}) {
  return (
    <div className="page-heading">
      <div>
        <h1>
          {title} {emoji && <span className="wave" aria-hidden="true">{emoji}</span>}
        </h1>
        <p className="muted">{subtitle}</p>
      </div>
      {actions && <div className="page-heading-actions">{actions}</div>}
    </div>
  );
}

interface NavItem {
  label: string;
  icon: IconType;
  target?: string;
  role?: Role;
}

const navigation: Record<Role, NavItem[]> = {
  board: [
    { label: "Shared Board", icon: GridIcon, target: "board-top" },
    { label: "Map Explorer", icon: MapPinIcon, target: "map-section" },
    { label: "Collection Points", icon: BoxIcon, target: "collection-points" },
    { label: "Shelters & Needs", icon: HomeHeartIcon, target: "shelter-needs" },
    { label: "Runs & Volunteers", icon: PeopleIcon, target: "suggested-runs" },
    { label: "Donations", icon: GiftIcon, target: "shareable-alerts" },
  ],
  coordinator: [
    { label: "Overview", icon: HomeIcon, target: "coordinator-top" },
    { label: "Donated Stock", icon: BoxIcon, target: "add-stock" },
    { label: "Reserved Claims", icon: ClockIcon, target: "reserved-claims" },
    { label: "Returns", icon: ReturnIcon, target: "returns" },
    { label: "Claimed Runs", icon: TruckIcon, target: "coordinator-claims" },
    { label: "Unit Prices", icon: RupeeIcon, target: "unit-prices" },
    { label: "Post a Need", icon: PlusIcon, target: "post-need" },
    { label: "Open Needs", icon: ListIcon, target: "open-needs" },
    { label: "Drop Codes", icon: QrIcon, target: "drop-codes" },
    { label: "Incoming Claims", icon: TruckIcon, target: "incoming-claims" },
    { label: "Shelter activity", icon: ActivityIcon, target: "shelter-activity" },
    { label: "Shared Board", icon: GridIcon, role: "board" },
  ],
  shelter: [
    { label: "Desk Home", icon: HomeIcon, target: "shelter-top" },
    { label: "Post a Need", icon: PlusIcon, target: "post-need" },
    { label: "Open Needs", icon: ListIcon, target: "open-needs" },
    { label: "Drop Codes", icon: QrIcon, target: "drop-codes" },
    { label: "Incoming Claims", icon: TruckIcon, target: "incoming-claims" },
    { label: "Shelter activity", icon: ActivityIcon, target: "shelter-activity" },
    { label: "Shared Board", icon: GridIcon, role: "board" },
  ],
  volunteer: [
    { label: "Volunteer Desk", icon: HomeIcon, target: "volunteer-top" },
    { label: "My Runs", icon: FlagIcon, target: "my-runs" },
    { label: "Available Runs", icon: BoxIcon, target: "available-runs" },
    { label: "Shared Board", icon: GridIcon, role: "board" },
  ],
};

const deskNames: Record<Role, string> = {
  board: "Shared board",
  coordinator: "Shelter Desk",
  shelter: "Shelter Desk",
  volunteer: "Volunteer Desk",
};

function Sidebar({
  role,
  onRole,
  onWelcome,
  onScroll,
  accountRole,
  onSignOut,
}: {
  role: Role;
  onRole: (role: Role) => void;
  onWelcome: () => void;
  onScroll: (id: string) => void;
  accountRole: AccountRole | null;
  onSignOut: () => void;
}) {
  const [active, setActive] = useState(0);
  useEffect(() => setActive(0), [role]);
  const items = navigation[role];
  return (
    <aside className="sidebar">
      <button type="button" className="sidebar-brand" onClick={onWelcome} aria-label="Donazon, return to the home page">
        <img src="/donazon-logo.png" alt="Donazon" />
        {role !== "board" && <span>{deskNames[role]}</span>}
      </button>
      <nav className="sidebar-nav" aria-label={`${deskNames[role]} sections`}>
        {items.map((item, index) => {
          const IconComponent = item.icon;
          const isActive = index === active && !item.role;
          return (
            <button
              key={item.label}
              type="button"
              className={isActive ? "nav-item active" : "nav-item"}
              aria-current={isActive ? "location" : undefined}
              onClick={() => {
                if (item.role) {
                  onRole(item.role);
                  return;
                }
                setActive(index);
                if (item.target) onScroll(item.target);
              }}
            >
              <IconComponent size={19} />
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>
      <div className="sidebar-bottom">
        {role === "volunteer" ? (
          <div className="sidebar-card pink">
            <strong>
              You're making a difference! <HeartIcon size={15} />
            </strong>
            <p>Every delivery helps your community.</p>
            <svg className="sidebar-van" viewBox="0 0 160 70" aria-hidden="true">
              <path d="M20 48h8m-18-8h14m-10-8h10" stroke="#c9b6ef" strokeWidth="3" strokeLinecap="round" />
              <rect x="38" y="18" width="70" height="36" rx="8" fill="#fff" stroke="#b59be6" strokeWidth="2" />
              <path d="M108 26h20l14 14v14h-34z" fill="#efe7fb" stroke="#b59be6" strokeWidth="2" />
              <path d="M112 30h14l9 10h-23z" fill="#cfe0fb" />
              <circle cx="58" cy="55" r="8" fill="#5d4a96" />
              <circle cx="126" cy="55" r="8" fill="#5d4a96" />
              <path d="M72 36c-4-7-14-4-12 2 1 5 8 7 12 11 4-4 11-6 12-11 2-6-8-9-12-2z" fill="#e94f8a" />
            </svg>
          </div>
        ) : role === "shelter" ? (
          <div className="sidebar-card">
            <HomeHeartIcon size={26} />
            <div>
              <strong>Drop codes keep deliveries safe</strong>
              <p>Share each code with the volunteer only when the delivery arrives.</p>
            </div>
          </div>
        ) : (
          <button type="button" className="sidebar-card how-it-works" onClick={() => onRole("board")}>
            <SparkleIcon size={22} />
            <div>
              <strong>How it works</strong>
              <p>Understand the board, roles and how we coordinate aid.</p>
            </div>
            <ArrowRightIcon size={18} />
          </button>
        )}
        {accountRole && role === "board" && (
          <button type="button" className="nav-item switch-role" onClick={() => onRole(accountRole === "shelter" ? "coordinator" : accountRole)}>
            <SwapIcon size={19} />
            <span>Back to my {accountRole === "volunteer" ? "volunteer" : "shelter"} desk</span>
          </button>
        )}
        <button type="button" className="nav-item switch-role" onClick={onWelcome}>
          <HomeIcon size={19} />
          <span>Home</span>
        </button>
        {accountRole && (
          <button type="button" className="nav-item switch-role" onClick={onSignOut}>
            <LockIcon size={19} />
            <span>Sign out</span>
          </button>
        )}
        <p className="sidebar-secure">
          <LockIcon size={14} /> All data is shared with the community board.
        </p>
      </div>
    </aside>
  );
}

function initialsFor(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const letters = parts.slice(0, 2).map((part) => part[0]?.toUpperCase() ?? "");
  return letters.join("") || "?";
}

function TopBar({
  role,
  account,
  onAccountRole,
  onBoard,
  onDonor,
  onWelcome,
  onSignOut,
  board,
}: {
  role: Role;
  account: Session["account"] | null;
  onAccountRole: (role: AccountRole) => void;
  onBoard: () => void;
  onDonor: () => void;
  onWelcome: () => void;
  onSignOut: () => void;
  board: Board | null;
}) {
  const openNeeds = (board?.needs ?? []).filter((need) => need.outstanding > 0).length;
  const profile = account
    ? {
        initials: initialsFor(account.name),
        name: account.name,
        sub: `${account.role === "volunteer" ? "Volunteer" : "Shelter"} account`,
      }
    : { initials: "SB", name: "Visitor", sub: "Shared board" };
  return (
    <header className="topbar">
      <button type="button" className="topbar-logo" onClick={onWelcome} aria-label="Donazon, return to the home page">
        <img src="/donazon-logo.png" alt="Donazon" />
      </button>
      <nav className="role-tabs" aria-label="Role">
        <button
          type="button"
          className={role === "board" ? "role-tab active" : "role-tab"}
          aria-pressed={role === "board"}
          onClick={onBoard}
        >
          <GridIcon size={17} />
          {roleTabLabels.board}
        </button>
        {roles
          .filter((item): item is { id: AccountRole; label: string; icon: IconType } => item.id !== "board" && item.id !== "shelter")
          .filter((item) => !account || account.role === item.id || (item.id === "coordinator" && account.role === "shelter"))
          .map((item) => {
            const IconComponent = item.icon;
            const signedInHere = account?.role === item.id || (item.id === "coordinator" && account?.role === "shelter");
            return (
              <button
                key={item.id}
                type="button"
                className={role === item.id ? "role-tab active" : "role-tab"}
                aria-pressed={role === item.id}
                title={signedInHere ? `Open your ${ROLE_NAMES[item.id].toLowerCase()} desk` : `Sign in as ${ROLE_NAMES[item.id]}`}
                onClick={() => onAccountRole(item.id)}
              >
                <IconComponent size={17} />
                {signedInHere ? `My ${item.id === "volunteer" ? "Volunteer" : "Shelter"} desk` : roleTabLabels[item.id]}
              </button>
            );
          })}
        <button type="button" className="role-tab donor-tab" onClick={onDonor}>
          <GiftIcon size={17} />
          Donor
        </button>
      </nav>
      <div className="topbar-profile">
        <span className="bell" title={`${openNeeds} open needs`} aria-label={`${openNeeds} open shelter needs`}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z" />
            <path d="M10 20a2 2 0 0 0 4 0" />
          </svg>
          {openNeeds > 0 && <span className="bell-count">{openNeeds}</span>}
        </span>
        <span className="avatar" aria-hidden="true">
          {profile.initials}
        </span>
        <span className="profile-text">
          <strong>{profile.name}</strong>
          <span>{profile.sub}</span>
        </span>
        {account && (
          <button type="button" className="secondary topbar-signout" onClick={onSignOut}>
            Sign out
          </button>
        )}
      </div>
    </header>
  );
}

function SectionTitle({ icon: IconComponent, children, action }: { icon: IconType; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="section-title">
      <h3>
        <span className="section-icon">
          <IconComponent size={19} />
        </span>
        {children}
      </h3>
      {action}
    </div>
  );
}

function BoardView({
  board,
  loading,
  onRefresh,
  refreshing,
  onVolunteer,
}: {
  board: Board | null;
  loading: boolean;
  onRefresh: () => Promise<void>;
  refreshing: boolean;
  onVolunteer: () => void;
}) {
  const points = board?.points ?? [];
  const needs = board?.needs ?? [];
  const hasStock = points.some((point) =>
    inventoryList(point.inventory ?? {}).some(
      (entry) => entry.available + entry.reserved + entry.inTransit > 0,
    ),
  );

  const totals = useMemo(() => {
    const sum = { available: 0, reserved: 0, inTransit: 0 };
    for (const point of points) {
      for (const entry of inventoryList(point.inventory ?? {})) {
        sum.available += entry.available;
        sum.reserved += entry.reserved;
        sum.inTransit += entry.inTransit;
      }
    }
    return sum;
  }, [points]);

  const shelterGroups = useMemo(() => {
    const groups = new Map<string, { shelterId: string; name: string; area: string; needs: ShelterNeed[] }>();
    for (const need of needs) {
      const group = groups.get(need.shelterId) ?? { shelterId: need.shelterId, name: need.name, area: need.area, needs: [] };
      group.needs.push(need);
      groups.set(need.shelterId, group);
    }
    const rank = (color?: string) => (color === "red" ? 0 : color === "amber" ? 1 : 2);
    return [...groups.values()].sort(
      (a, b) => Math.min(...a.needs.map((n) => rank(n.color))) - Math.min(...b.needs.map((n) => rank(n.color))),
    );
  }, [needs]);

  const initialLoading = loading && !board;

  return (
    <section className="board" id="board-top" aria-label="Shared board">
      <div className="board-top-grid">
        <div id="map-section" className="anchor">
          <MapView board={board} />
        </div>
        <section className="panel stock-summary" aria-label="Collection point stock">
          <SectionTitle
            icon={BoxIcon}
            action={
              <button type="button" className="text-button" onClick={() => void onRefresh()} disabled={refreshing}>
                <RefreshIcon size={15} className={refreshing ? "spin" : ""} />
                {refreshing ? "Refreshing…" : "Refresh"}
              </button>
            }
          >
            Collection Point Stock
          </SectionTitle>
          {initialLoading ? (
            <Skeleton lines={4} />
          ) : (
            <>
              <div className="stat-tiles">
                <div className="stat-tile pink">
                  <span className="stat-label">Available</span>
                  <strong>
                    <AnimatedNumber value={totals.available} />
                  </strong>
                  <span className="stat-unit">items</span>
                  <span className="stat-icon"><CheckIcon size={20} strokeWidth={2.4} /></span>
                </div>
                <div className="stat-tile purple">
                  <span className="stat-label">Reserved</span>
                  <strong>
                    <AnimatedNumber value={totals.reserved} />
                  </strong>
                  <span className="stat-unit">items</span>
                  <span className="stat-icon"><LockIcon size={20} /></span>
                </div>
                <div className="stat-tile blue">
                  <span className="stat-label">In Transit</span>
                  <strong>
                    <AnimatedNumber value={totals.inTransit} />
                  </strong>
                  <span className="stat-unit">items</span>
                  <span className="stat-icon"><TruckIcon size={20} /></span>
                </div>
              </div>
              <p className="muted small">
                {board ? `Updated ${formatTime(board.generatedAt)}` : "Loading the latest counts"} · {points.length} collection points reporting
              </p>
            </>
          )}
        </section>
      </div>

      <section className="panel anchor" id="collection-points" aria-label="Collection points">
        <SectionTitle icon={MapPinIcon}>Collection points</SectionTitle>
        <p className="muted small">Where the material is now</p>
          {initialLoading ? (
            <Skeleton lines={4} />
          ) : points.length === 0 || !hasStock ? (
            <p className="empty">No material logged yet.</p>
          ) : (
            <ul className="cards compact point-grid">
              {points.map((point) => (
                <li key={point.pointId} className="card" data-point={point.pointId}>
                  <div className="card-title">
                    <strong>
                      <MapPinIcon size={16} className="inline-icon blue" /> {point.name}
                    </strong>
                    <span className="checkpoint">{point.checkpointLabel}</span>
                  </div>
                  <p className="muted small">{point.area}</p>
                  <ul className="inventory">
                    {inventoryList(point.inventory ?? {}).map((entry) => (
                      <li key={entry.itemType} data-item={entry.itemType}>
                        <strong className="item-name">{entry.itemName}</strong>
                        <dl className="counts three">
                          <div>
                            <dt>Available</dt>
                            <dd data-field="available">
                              <AnimatedNumber value={entry.available} />
                            </dd>
                          </div>
                          <div>
                            <dt>Reserved</dt>
                            <dd data-field="reserved">
                              <AnimatedNumber value={entry.reserved} />
                            </dd>
                          </div>
                          <div>
                            <dt>In transit</dt>
                            <dd data-field="inTransit">
                              <AnimatedNumber value={entry.inTransit} />
                            </dd>
                          </div>
                        </dl>
                      </li>
                    ))}
                  </ul>
                  {inventoryList(point.inventory ?? {}).some((entry) => entry.reserved > 0) && (
                    <p className="reserved-note">
                      <span className="checkpoint reserved">Reserved for pickup</span>
                    </p>
                  )}
                  {inventoryList(point.inventory ?? {}).some((entry) => entry.inTransit > 0) && (
                    <p className="reserved-note">
                      <span className="checkpoint">In transit</span>
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}
      </section>

      <section className="panel anchor" id="shelter-needs" aria-label="Shelter needs">
        <SectionTitle icon={HomeHeartIcon}>Shelter Needs Overview</SectionTitle>
        <p className="muted">Red needs are listed first. A need turns red when it is urgent or stays uncovered past its cover window.</p>
        {initialLoading ? (
          <Skeleton lines={4} />
        ) : needs.length === 0 ? (
          <p className="empty">No shelter needs posted yet.</p>
        ) : (
          <div className="shelter-groups">
            {shelterGroups.map((group) => {
              const colors = group.needs.map((need) => need.color ?? (need.urgent ? "red" : "amber"));
              const groupColor = colors.includes("red") ? "red" : colors.includes("amber") ? "amber" : "green";
              const open = group.needs.filter((need) => need.outstanding > 0).length;
              return (
                <div key={group.shelterId} className={`shelter-group color-${groupColor}`}>
                  <div className="shelter-group-head">
                    <span className={`need-level ${groupColor}`}>
                      {groupColor === "red" ? "High need" : groupColor === "amber" ? "Medium need" : "Low need"}
                    </span>
                    <strong>{group.name}</strong>
                    <span className="muted small">
                      {group.area} · {open} open {open === 1 ? "need" : "needs"}
                    </span>
                  </div>
                  <ul className="cards">
                    {group.needs.map((need) => (
                      <li
                        key={need.needId}
                        className={`card color-${need.color ?? (need.urgent ? "red" : "amber")}`}
                        data-need={need.needId}
                        data-color={need.color}
                      >
                        <div className="card-title">
                          <strong className="item-name">{need.itemName || need.itemType}</strong>
                          <span className="badges">
                            <span className={`badge color-badge ${need.color ?? "amber"}`}>{colorLabel(need.color)}</span>
                            {need.urgent ? <span className="badge">Urgent</span> : <span className="badge quiet">Routine</span>}
                          </span>
                        </div>
                        <p className="muted small">{need.name} · {need.area}</p>
                        {need.outstanding > 0 && need.uncoveredSince && (
                          <p className="muted small" data-field="uncovered">
                            Uncovered for {need.uncoveredHours ?? 0} hours, since {formatTime(need.uncoveredSince)}
                          </p>
                        )}
                        <p className="need-line">
                          Needs <strong>{itemLabel(need.itemType, need.required, need.itemName)}</strong>
                        </p>
                        <dl className="counts three">
                          <div>
                            <dt>Outstanding</dt>
                            <dd data-field="outstanding">
                              <AnimatedNumber value={need.outstanding} />
                            </dd>
                          </div>
                          <div>
                            <dt>Reserved</dt>
                            <dd data-field="reserved">
                              <AnimatedNumber value={need.reserved} />
                            </dd>
                          </div>
                          <div>
                            <dt>Received</dt>
                            <dd data-field="received">
                              <AnimatedNumber value={need.received} />
                            </dd>
                          </div>
                        </dl>
                        <ShareButtons
                          title={`${need.name} needs ${need.itemName || need.itemType}`}
                          text={alertTextFor(
                            board,
                            need.needId,
                            `${need.name} in ${need.area} needs ${itemLabel(need.itemType, need.outstanding, need.itemName)}.`,
                          )}
                          path={publicNeedPath(need.needId)}
                        />
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section className="panel suggestions anchor" id="suggested-runs" aria-label="Suggested runs">
        <SectionTitle
          icon={HandHeartIcon}
          action={
            <button type="button" className="text-button" onClick={onVolunteer}>
              Volunteer for a run <ArrowRightIcon size={15} />
            </button>
          }
        >
          Suggested Volunteer Runs
        </SectionTitle>
        <SuggestionList
          suggestions={board?.suggestions ?? []}
          uncovered={board?.uncovered ?? []}
          loading={initialLoading}
          claimAction={(suggestion) => (
            <button type="button" className="blue-button" onClick={onVolunteer} aria-label={`Volunteer for the run from ${suggestion.pointName} to ${suggestion.shelterName}`}>
              Volunteer for this run
            </button>
          )}
        />
      </section>

      <div className="anchor" id="shareable-alerts">
        <AlertsPanel alerts={board?.alerts ?? []} loading={initialLoading} />
      </div>

    </section>
  );
}

function ShelterActivity({ activity }: { activity: ActivityEntry[] }) {
  return (
    <section className="panel activity anchor" id="shelter-activity" aria-label="Shelter activity">
      <SectionTitle icon={ActivityIcon}>Shelter activity</SectionTitle>
      {activity.length === 0 ? (
        <p className="empty">No activity yet.</p>
      ) : (
        <ol>
          {activity.map((entry) => (
            <li key={entry.activityId}>
              <span className="activity-dot" aria-hidden="true" />
              <span>{entry.detail}</span>
              <span className="muted small">{formatTime(entry.at)}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function AlertsPanel({ alerts, loading }: { alerts: Alert[]; loading: boolean }) {
  return (
    <section className="panel" aria-label="Shareable alerts">
      <SectionTitle icon={GiftIcon}>Shareable alerts</SectionTitle>
      <p className="muted">Red needs are listed first. Share a request through WhatsApp, Telegram, SMS, email, or any app.</p>
      {loading ? (
        <Skeleton lines={3} />
      ) : alerts.length === 0 ? (
        <p className="empty">No alerts yet.</p>
      ) : (
        <ul className="cards alert-grid">
          {alerts.map((alert) => (
            <li key={alert.alertId} className={`card color-${alert.color}`} data-alert={alert.needId}>
              <div className="card-title">
                <strong>
                  {alert.shelterName}: {itemLabel(alert.itemType, alert.outstanding, alert.itemName)} outstanding
                </strong>
                <span className={`badge color-badge ${alert.color}`}>{colorLabel(alert.color)}</span>
              </div>
              <p className="share-text">{alert.text}</p>
              <ShareButtons
                title={`${alert.shelterName} needs ${alert.itemName}`}
                text={alert.text}
                path={alert.publicPath}
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const PROGRESS_STEPS: Array<{ key: string; label: string; time: (claim: Claim) => string | undefined }> = [
  { key: "Reserved", label: "Reserved", time: (claim) => claim.claimedAt },
  { key: "PickedUp", label: "Picked up", time: (claim) => claim.pickedUpAt },
  { key: "InTransit", label: "In transit", time: (claim) => claim.inTransitAt },
  { key: "Arrived", label: "Arrived at shelter", time: (claim) => claim.arrivedAt },
  { key: "Received", label: "Delivered", time: (claim) => claim.receivedAt },
];

function progressIndex(claim: Claim) {
  if (claim.checkpoint === "Received" || ((claim.checkpoint === "ReturnPending" || claim.checkpoint === "Returned") && claim.receivedAt)) {
    return 4;
  }
  if (claim.checkpoint === "ReturnPending" || claim.checkpoint === "Returned") {
    if (claim.arrivedAt) return 3;
    if (claim.inTransitAt) return 2;
    if (claim.pickedUpAt) return 1;
  }
  const index = PROGRESS_STEPS.findIndex((step) => step.key === claim.checkpoint);
  return index;
}

function CheckpointProgress({ claim }: { claim: Claim }) {
  const stopped = claim.checkpoint === "Cancelled" || claim.checkpoint === "Expired";
  const current = progressIndex(claim);
  if (stopped) {
    return (
      <p className="progress-stopped">
        <XIcon size={15} /> {claim.checkpointLabel || checkpointLabel(claim.checkpoint)}
      </p>
    );
  }
  const percent = current <= 0 ? 0 : (Math.min(current, 4) / 4) * 100;
  return (
    <ol className="progress" aria-label={`Delivery progress: ${claim.checkpointLabel || checkpointLabel(claim.checkpoint)}`}>
      <li className="progress-line" aria-hidden="true">
        <span style={{ width: `${percent}%` }} />
      </li>
      {PROGRESS_STEPS.map((step, index) => {
        const state = index < current || (index === current && index === 4) ? "done" : index === current ? "current" : "upcoming";
        const time = formatShortTime(step.time(claim));
        return (
          <li key={step.key} className={`progress-step ${state}`}>
            <span className="progress-dot" aria-hidden="true">
              {state === "done" ? <CheckIcon size={13} strokeWidth={3} /> : state === "current" ? <MapPinIcon size={13} /> : null}
            </span>
            <span className="progress-label">{step.label}</span>
            {time && index <= current && <span className="progress-time">{time}</span>}
          </li>
        );
      })}
    </ol>
  );
}

function ClaimList({
  claims,
  emptyText,
  showVolunteer,
  actions,
  briefs = false,
  progress = false,
  compact = false,
}: {
  claims: Claim[];
  emptyText: string;
  showVolunteer: boolean;
  actions?: (claim: Claim) => ReactNode;
  briefs?: boolean;
  progress?: boolean;
  compact?: boolean;
}) {
  if (claims.length === 0) {
    return <p className="empty">{emptyText}</p>;
  }
  return (
    <ul className={compact ? "cards rows" : "cards"}>
      {claims.map((claim) => (
        <li
          key={claim.claimId}
          className={compact ? "card row-card" : "card"}
          data-claim={claim.claimId}
          data-checkpoint={claim.checkpoint}
        >
          <div className="row-main">
            {compact && (
              <span className="row-icon" aria-hidden="true">
                <BoxIcon size={20} />
              </span>
            )}
            <div className="row-text">
              <div className="card-title">
                <strong>
                  {claim.pointName} to {claim.shelterName}
                </strong>
                <span className={claim.checkpoint === "Reserved" ? "checkpoint reserved" : "checkpoint"}>
                  {claim.checkpointLabel || checkpointLabel(claim.checkpoint)}
                </span>
              </div>
              {showVolunteer && <p className="muted small">Volunteer: {claim.volunteerName}</p>}
              <p className="need-line">
                {claim.checkpoint === "Received" || (claim.checkpoint === "Returned" && claim.receivedAt) || (claim.checkpoint === "ReturnPending" && claim.receivedAt)
                  ? "Delivered"
                  : claim.checkpoint === "Cancelled" || claim.checkpoint === "Expired"
                    ? "Claimed"
                    : "Deliver"}{" "}
                <strong>
                  {itemLabel(
                    claim.itemType,
                    claim.checkpoint === "Cancelled" || claim.checkpoint === "Expired" ? claim.qty : deliverQuantity(claim),
                    claim.itemName,
                  )}
                </strong>
              </p>
              {claim.returnInstruction && (
                <p className="return-instruction" data-field="returnInstruction">
                  {claim.returnInstruction}
                </p>
              )}
              {(claim.qtyReturn ?? 0) > 0 && claim.returnConfirmed && (
                <p className="muted">Returned {itemLabel(claim.itemType, claim.qtyReturn ?? 0, claim.itemName)} to {claim.pointName}</p>
              )}
              {claim.checkpoint === "Reserved" && (
                <p className="deadline">
                  <ClockIcon size={15} /> Pick up by <strong>{formatTime(claim.pickupBy)}</strong>
                </p>
              )}
              {!progress && claim.pickedUpAt && <p className="muted small">Picked up {formatTime(claim.pickedUpAt)}</p>}
              {!progress && claim.inTransitAt && <p className="muted small">Trip started {formatTime(claim.inTransitAt)}</p>}
              {!progress && claim.arrivedAt && <p className="muted small">Arrived {formatTime(claim.arrivedAt)}</p>}
              {!progress && claim.receivedAt && <p className="muted small">Received {formatTime(claim.receivedAt)}</p>}
              {progress && <CheckpointProgress claim={claim} />}
            </div>
          </div>
          {actions && <div className="claim-action">{actions(claim)}</div>}
        </li>
      ))}
    </ul>
  );
}

function newIdempotencyKey() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `claim-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

const ACTIVE_RUN = new Set(["Reserved", "PickedUp", "InTransit", "Arrived", "ReturnPending"]);

function nextCheckpointText(claim: Claim) {
  switch (claim.checkpoint) {
    case "Reserved":
      return { title: claim.pointName, detail: `Reserved for pickup until ${formatTime(claim.pickupBy)}` };
    case "PickedUp":
      return { title: `Start the trip to ${claim.shelterName}`, detail: `Carrying items from ${claim.pointName}` };
    case "InTransit":
      return { title: claim.shelterName, detail: "Mark arrival when you reach the shelter" };
    case "Arrived":
      return { title: `Enter the drop code at ${claim.shelterName}`, detail: "Ask the shelter for the 6-digit code for this delivery" };
    case "ReturnPending":
      return { title: `Return items to ${claim.pointName}`, detail: claim.returnInstruction || "The shelter confirms the return" };
    default:
      return { title: claim.checkpointLabel || checkpointLabel(claim.checkpoint), detail: "" };
  }
}

function VolunteerDesk({
  board,
  loading,
  notify,
  onConflict,
  onSwitchRole,
  accountName,
}: {
  board: Board | null;
  loading: boolean;
  notify: Notify;
  onConflict: () => Promise<void>;
  onSwitchRole: (role: Role) => void;
  accountName: string;
}) {
  const [volunteerName] = useState(accountName);
  const [claiming, setClaiming] = useState<string | null>(null);
  const [deliveryClaim, setDeliveryClaim] = useState<string | null>(null);
  const attemptKeys = useRef<Record<string, string>>({});

  const name = volunteerName.trim();
  const myClaims = (board?.claims ?? []).filter((claim) => claim.volunteerName === name);
  const currentRuns = myClaims.filter((claim) => ACTIVE_RUN.has(claim.checkpoint));
  const pastRuns = myClaims.filter((claim) => !ACTIVE_RUN.has(claim.checkpoint));
  const dialogClaim = myClaims.find((claim) => claim.claimId === deliveryClaim) ?? null;

  async function claim(suggestion: Suggestion) {
    if (!name) {
      notify.error("Enter your volunteer name before claiming a run.");
      return;
    }
    const attempt = `${suggestion.suggestionId}|${suggestion.qty}|${name}`;
    const idempotencyKey = attemptKeys.current[attempt] || newIdempotencyKey();
    attemptKeys.current[attempt] = idempotencyKey;
    setClaiming(suggestion.suggestionId);
    try {
      const result = await claimRun({
        suggestionId: suggestion.suggestionId,
        needId: suggestion.needId,
        pointId: suggestion.pointId,
        itemType: suggestion.itemType,
        qty: suggestion.qty,
        volunteerName: name,
        idempotencyKey,
      });
      delete attemptKeys.current[attempt];
      await notify.saved(
        `Reserved ${itemLabel(result.claim.itemType, result.claim.qty, result.claim.itemName)} at ${result.claim.pointName} for ${result.claim.shelterName}. Pick up by ${formatTime(result.claim.pickupBy)}.`,
      );
    } catch (err) {
      const status = err && typeof err === "object" && "status" in err ? Number(err.status) : 0;
      if (status === 409 || status === 400 || status === 404) {
        delete attemptKeys.current[attempt];
      }
      const message = err instanceof Error ? err.message : "Could not sign you up for this run.";
      if (status === 409) {
        await onConflict();
      }
      notify.error(message);
    } finally {
      setClaiming(null);
    }
  }

  async function runAction(action: () => Promise<{ claim: Claim }>, message: (claim: Claim) => string) {
    setClaiming("checkpoint");
    try {
      const result = await action();
      await notify.saved(message(result.claim));
    } catch (err) {
      const messageText = err instanceof Error ? err.message : "Could not update this run.";
      await onConflict();
      notify.error(messageText);
    } finally {
      setClaiming(null);
    }
  }

  async function submitDelivery(claim: Claim, code: string): Promise<string | null> {
    const quantity = itemLabel(claim.itemType, deliverQuantity(claim), claim.itemName);
    try {
      const result = await deliverClaim(claim.claimId, code.trim());
      setDeliveryClaim(null);
      await notify.saved(
        `${claim.shelterName} received ${quantity}.${result.claim.checkpoint === "ReturnPending" && result.claim.returnInstruction ? ` ${result.claim.returnInstruction}.` : ""}`,
      );
      return null;
    } catch (err) {
      await onConflict();
      return err instanceof Error ? err.message : "Could not confirm this delivery.";
    }
  }

  function nextAction(claim: Claim) {
    const quantity = itemLabel(claim.itemType, deliverQuantity(claim), claim.itemName);
    const busy = claiming !== null;
    if (claim.checkpoint === "Reserved") {
      return (
        <div className="inline">
          <button
            type="button"
            className="blue-button"
            disabled={busy}
            onClick={() =>
              void runAction(
                () => advanceClaim(claim.claimId, "pickup", "volunteer"),
                () => `Pickup confirmed for ${quantity} at ${claim.pointName}.`,
              )
            }
          >
            {claiming === "checkpoint" ? <Spinner /> : <CheckCircleIcon size={17} />}
            Confirm Pickup
          </button>
          <button
            type="button"
            className="danger-button"
            disabled={busy}
            onClick={() =>
              void runAction(
                () => cancelClaim(claim.claimId, "volunteer"),
                () => `Cancelled your run for ${quantity} at ${claim.pointName}.`,
              )
            }
          >
            <XIcon size={16} />
            Cancel my run
          </button>
        </div>
      );
    }
    if (["Cancelled", "Expired", "ReturnPending", "Returned"].includes(claim.checkpoint)) {
      return <p className="muted">{claim.checkpointLabel || checkpointLabel(claim.checkpoint)}</p>;
    }
    if (claim.checkpoint === "PickedUp") {
      return (
        <button
          type="button"
          className="blue-button"
          disabled={busy}
          onClick={() =>
            void runAction(
              () => advanceClaim(claim.claimId, "transit", "volunteer"),
              () => `Trip started with ${quantity} to ${claim.shelterName}.`,
            )
          }
        >
          {claiming === "checkpoint" ? <Spinner /> : <TruckIcon size={17} />}
          Start trip
        </button>
      );
    }
    if (claim.checkpoint === "InTransit") {
      return (
        <button
          type="button"
          className="blue-button"
          disabled={busy}
          onClick={() =>
            void runAction(
              () => advanceClaim(claim.claimId, "arrive", "volunteer"),
              () => `Arrived at ${claim.shelterName} with ${quantity}.`,
            )
          }
        >
          {claiming === "checkpoint" ? <Spinner /> : <MapPinIcon size={17} />}
          Mark arrived
        </button>
      );
    }
    if (claim.checkpoint === "Arrived") {
      return (
        <div className="inline">
          <button type="button" disabled={busy} onClick={() => setDeliveryClaim(claim.claimId)}>
            <CheckCircleIcon size={17} />
            Confirm delivery
          </button>
          {claim.codeLocked && <p className="muted">This drop code is locked. Ask the shelter to issue a new code.</p>}
        </div>
      );
    }
    return <p className="muted">Received by shelter</p>;
  }

  return (
    <section className="desk volunteer-desk anchor" id="volunteer-top" aria-label="Volunteer suggestions">
      <PageHeading
        title={`Welcome back, ${name || "Volunteer"}!`}
        emoji="💗"
        subtitle="Volunteer Desk · Your hub for community deliveries and impact."
        actions={
          <label className="volunteer-name">
            <span>Volunteer name</span>
            <input value={volunteerName} readOnly aria-label="Volunteer name" title="This name comes from your volunteer account" />
          </label>
        }
      />
      <p className="muted desk-note">Volunteer for a suggested run to reserve it for pickup.</p>

      <section className="my-run anchor" id="my-runs" aria-label="My Run">
        <div className="section-title">
          <h3>My Current Run</h3>
          <span className="muted small">My Run</span>
        </div>
        {loading && !board ? (
          <section className="panel">
            <Skeleton lines={4} />
          </section>
        ) : currentRuns.length === 0 ? (
          <section className="panel">
            <ClaimList claims={[]} emptyText="You have no claimed runs yet." showVolunteer={false} />
          </section>
        ) : (
          <div className="current-runs">
            {currentRuns.map((claim) => {
              const next = nextCheckpointText(claim);
              return (
                <section key={claim.claimId} className="panel current-run" data-claim={claim.claimId} data-checkpoint={claim.checkpoint}>
                  <div className="current-run-main">
                    <p className="eyebrow-label">Pickup &amp; Delivery</p>
                    <div className="current-run-title">
                      <span className="round-icon purple">
                        <HandHeartIcon size={24} />
                      </span>
                      <div>
                        <strong>
                          {claim.pointName} to {claim.shelterName}
                        </strong>
                        <p className="muted small">
                          <span className={claim.checkpoint === "Reserved" ? "checkpoint reserved" : "checkpoint"}>
                            {claim.checkpointLabel || checkpointLabel(claim.checkpoint)}
                          </span>
                        </p>
                      </div>
                    </div>
                    <CheckpointProgress claim={claim} />
                    {claim.returnInstruction && (
                      <p className="return-instruction" data-field="returnInstruction">
                        {claim.returnInstruction}
                      </p>
                    )}
                  </div>
                  <div className="current-run-next">
                    <p className="eyebrow-label">Next Checkpoint</p>
                    <div className="current-run-title">
                      <span className="round-icon blue">
                        <CalendarIcon size={22} />
                      </span>
                      <div>
                        <strong>{next.title}</strong>
                        {next.detail && <p className="muted small">{next.detail}</p>}
                      </div>
                    </div>
                    <p className="need-line">
                      {itemLabel(claim.itemType, deliverQuantity(claim), claim.itemName)} for {claim.shelterName}
                    </p>
                    {nextAction(claim)}
                  </div>
                </section>
              );
            })}
          </div>
        )}
      </section>

      <section className="anchor" id="available-runs">
        <div className="section-title">
          <h3>Suggested Runs</h3>
          <span className="muted small">Runs you might be a great fit for</span>
        </div>
        <SuggestionList
          suggestions={board?.suggestions ?? []}
          uncovered={board?.uncovered ?? []}
          loading={loading && !board}
          claimAction={(suggestion) => (
            <button
              type="button"
              className="claim-button outline"
              disabled={claiming !== null || !name}
              onClick={() => void claim(suggestion)}
            >
              {claiming === suggestion.suggestionId ? <Spinner /> : <HandHeartIcon size={17} />}
              {claiming === suggestion.suggestionId ? "Signing up…" : "Volunteer for this run"}
            </button>
          )}
        />
      </section>

      {pastRuns.length > 0 && (
        <section className="panel suggestions" aria-label="Past runs">
          <SectionTitle icon={CheckCircleIcon}>Past runs</SectionTitle>
          <ClaimList claims={pastRuns} emptyText="" showVolunteer={false} actions={nextAction} briefs progress />
        </section>
      )}

      <p className="muted small">
        Looking for the whole picture?{" "}
        <button type="button" className="text-button" onClick={() => onSwitchRole("board")}>
          Open the shared board
        </button>
      </p>

      {dialogClaim && (
        <DropCodeDialog
          key={dialogClaim.claimId}
          shelterName={dialogClaim.shelterName}
          itemText={itemLabel(dialogClaim.itemType, deliverQuantity(dialogClaim), dialogClaim.itemName)}
          locked={Boolean(dialogClaim.codeLocked)}
          onClose={() => setDeliveryClaim(null)}
          onSubmit={(code) => submitDelivery(dialogClaim, code)}
        />
      )}
    </section>
  );
}

function SuggestionList({
  suggestions,
  uncovered,
  loading,
  claimAction,
}: {
  suggestions: Suggestion[];
  uncovered: UncoveredNeed[];
  loading: boolean;
  claimAction?: (suggestion: Suggestion) => ReactNode;
}) {
  return (
    <div className="suggestion-list">
      {loading ? (
        <div className="skeleton-grid">
          <div className="card"><Skeleton lines={4} /></div>
          <div className="card"><Skeleton lines={4} /></div>
          <div className="card"><Skeleton lines={4} /></div>
        </div>
      ) : suggestions.length === 0 ? (
        <p className="empty">No suggested runs right now.</p>
      ) : (
        <ul className="cards">
          {suggestions.map((suggestion) => (
            <li
              key={suggestion.suggestionId}
              className={`card suggestion-card color-${suggestion.color ?? (suggestion.urgent ? "red" : "amber")}`}
              data-suggestion={suggestion.suggestionId}
            >
              <div className="card-title">
                <strong>
                  <span className="route">
                    {suggestion.pointName} <ArrowRightIcon size={14} /> {suggestion.shelterName}
                  </span>
                </strong>
                <span className="badges">
                  {suggestion.color && <span className={`badge color-badge ${suggestion.color}`}>{colorLabel(suggestion.color)}</span>}
                  {suggestion.urgent ? (
                    <span className="badge">Urgent</span>
                  ) : (
                    <span className="badge quiet">Routine</span>
                  )}
                </span>
              </div>
              <p className="need-line">
                Pick up <strong>{itemLabel(suggestion.itemType, suggestion.qty, suggestion.itemName)}</strong>
              </p>
              <dl className="counts">
                <div>
                  <dt>Quantity</dt>
                  <dd>{suggestion.qty}</dd>
                </div>
                <div>
                  <dt>{suggestion.distanceSource === "road" ? "Road distance" : "Straight-line distance"}</dt>
                  <dd>{suggestion.distanceKm.toFixed(1)} km</dd>
                </div>
              </dl>
              <p className="reason">{suggestion.reason.replace(/\s*This suggestion does not reserve stock\.?/g, "")}</p>
              {claimAction && <div className="claim-action">{claimAction(suggestion)}</div>}
            </li>
          ))}
        </ul>
      )}

      {uncovered.length > 0 && (
        <div className="uncovered">
          <h4>Uncovered</h4>
          <ul className="cards">
            {uncovered.map((item) => (
              <li key={item.needId} className={item.urgent ? "card urgent" : "card"} data-uncovered={item.needId}>
                <div className="card-title">
                  <strong>
                    {item.shelterName}: {itemLabel(item.itemType, item.unmetQty, item.itemName)} uncovered
                  </strong>
                  {item.urgent && <span className="badge">Urgent</span>}
                </div>
                <p className="reason">{item.reason}</p>
              </li>
            ))}
          </ul>
        </div>
      )}

      <p className="attribution">
        Distances ©{" "}
        <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">
          OpenStreetMap
        </a>{" "}
        contributors, routing by{" "}
        <a href="https://project-osrm.org/" target="_blank" rel="noreferrer">
          OSRM
        </a>
      </p>
    </div>
  );
}

function QuantityStepper({
  value,
  onChange,
  label,
  id,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  id?: string;
}) {
  const number = Number(value);
  function step(delta: number) {
    const base = Number.isFinite(number) && value.trim() !== "" ? Math.floor(number) : 0;
    onChange(String(Math.max(1, base + delta)));
  }
  return (
    <div className="stepper">
      <button type="button" className="stepper-button" onClick={() => step(-1)} aria-label={`Decrease ${label}`}>
        <MinusIcon size={16} />
      </button>
      <input
        id={id}
        inputMode="numeric"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        aria-label={label}
      />
      <button type="button" className="stepper-button" onClick={() => step(1)} aria-label={`Increase ${label}`}>
        <PlusIcon size={16} />
      </button>
    </div>
  );
}

function CoordinatorDesk({
  board,
  notify,
  loadBoard,
}: {
  board: Board;
  notify: Notify;
  loadBoard: () => Promise<void>;
}) {
  const [pointId, setPointId] = useState(board.points[0]?.pointId ?? "");
  const [itemType, setItemType] = useState("");
  const [qty, setQty] = useState("5");
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<string | null>(null);

  const point = board.points.find((item) => item.pointId === pointId);
  const itemNames = knownItemNames(board);
  const waiting = (board.claims ?? []).filter((claim) => claim.checkpoint === "Reserved");
  const returns = (board.claims ?? []).filter((claim) => hasPendingReturn(claim) && claim.checkpoint !== "Reserved");

  async function withPending(key: string, action: () => Promise<void>) {
    setPending(key);
    setBusy(true);
    try {
      await action();
    } finally {
      setBusy(false);
      setPending(null);
    }
  }

  async function cancel(claim: Claim) {
    await withPending(`cancel-${claim.claimId}`, async () => {
      try {
        await cancelClaim(claim.claimId, "coordinator");
        await notify.saved(`Cancelled the claim for ${itemLabel(claim.itemType, deliverQuantity(claim), claim.itemName)} at ${claim.pointName}.`);
      } catch (err) {
        await loadBoard();
        notify.error(err instanceof Error ? err.message : "Could not cancel this claim.");
      }
    });
  }

  async function acceptReturn(claim: Claim) {
    await withPending(`return-${claim.claimId}`, async () => {
      try {
        await confirmReturn(claim.claimId);
        await notify.saved(
          `Confirmed the return of ${itemLabel(claim.itemType, claim.qtyReturn ?? 0, claim.itemName)} to ${claim.pointName}.`,
        );
      } catch (err) {
        await loadBoard();
        notify.error(err instanceof Error ? err.message : "Could not confirm the return.");
      }
    });
  }

  async function confirmPickup(claim: Claim) {
    await withPending(`pickup-${claim.claimId}`, async () => {
      try {
        await advanceClaim(claim.claimId, "pickup", "coordinator");
        await notify.saved(`Pickup confirmed for ${itemLabel(claim.itemType, deliverQuantity(claim), claim.itemName)} at ${claim.pointName}.`);
      } catch (err) {
        const message = err instanceof Error ? err.message : "Could not confirm pickup.";
        await loadBoard();
        notify.error(message);
      }
    });
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!pointId) {
      notify.error("Choose a collection point.");
      return;
    }
    await withPending("stock", async () => {
      try {
        const amount = Number(qty);
        await addStock(pointId, itemType, amount);
        await notify.saved(`Logged ${itemLabel(itemType, amount, itemType.trim())} at ${point?.name ?? pointId}.`);
      } catch (err) {
        notify.error(err instanceof Error ? err.message : "Could not add stock.");
      }
    });
  }

  return (
    <section className="desk coordinator-desk anchor" id="coordinator-top">
      <PageHeading
        title="Shelter Desk"
        subtitle="Manage donations, shelter needs, claims, and returns."
        actions={
          point && (
            <span className="date-chip">
              <MapPinIcon size={17} />
              {point.name}
            </span>
          )
        }
      />

      <section className="panel form-panel anchor" id="add-stock">
        <SectionTitle icon={BoxIcon}>Add Donated Stock</SectionTitle>
        <p className="muted">Log donated items at a collection point.</p>
        <form onSubmit={submit} className="form stock-form">
          <label className="field-point">
            Collection Point
            <span className="input-with-icon">
              <MapPinIcon size={17} />
              <select value={pointId} onChange={(event) => setPointId(event.target.value)}>
                {board.points.map((item) => (
                  <option key={item.pointId} value={item.pointId}>
                    {item.name}
                  </option>
                ))}
              </select>
            </span>
          </label>
          <label className="field-item">
            Item Name
            <span className="input-with-icon">
              <TagIcon size={17} />
              <input
                list="coordinator-items"
                value={itemType}
                maxLength={60}
                placeholder="For example rice, soap bars, or medicines"
                onChange={(event) => setItemType(event.target.value)}
                aria-label="Item name"
                required
              />
            </span>
            <ItemNameOptions id="coordinator-items" names={itemNames} />
          </label>
          <div className="field field-qty">
            <span className="field-label">Quantity</span>
            <QuantityStepper value={qty} onChange={setQty} label="Quantity to add" />
          </div>
          <div className="form-submit">
            <button type="submit" disabled={busy}>
              {pending === "stock" ? <Spinner /> : <PlusIcon size={18} />}
              {pending === "stock" ? "Saving…" : "Add Stock"}
            </button>
            <p className="muted small hint">
              <InfoIcon size={15} /> Stock will be added to the selected collection point and available for reservation.
            </p>
          </div>
        </form>
        {point && (
          <p className="current">
            Now at {point.name}:{" "}
            {inventoryList(point.inventory ?? {})
              .map((entry) => itemLabel(entry.itemType, entry.available, entry.itemName))
              .join(", ") || "no items"}{" "}
            available.
            <span className="checkpoint">{point.checkpointLabel}</span>
          </p>
        )}
      </section>

      <div className="desk-columns">
        <section className="panel anchor" id="reserved-claims" aria-label="Reserved claims waiting for pickup">
          <div className="section-title">
            <h3>
              <span className="section-icon blue"><ClockIcon size={19} /></span>
              Reserved Claims Waiting Pickup
            </h3>
            <span className="count-pill blue">{waiting.length}</span>
          </div>
          <p className="muted">These items are reserved and waiting for pickup.</p>
          <ClaimList
            claims={waiting}
            emptyText="No claims are waiting for pickup."
            showVolunteer
            compact
            actions={(claim) => (
              <div className="inline">
                <button type="button" className="success-button" disabled={busy} onClick={() => void confirmPickup(claim)}>
                  {pending === `pickup-${claim.claimId}` ? <Spinner /> : <CheckCircleIcon size={16} />}
                  Confirm Pickup
                </button>
                <button type="button" className="danger-button" disabled={busy} onClick={() => void cancel(claim)}>
                  {pending === `cancel-${claim.claimId}` ? <Spinner /> : <XIcon size={15} />}
                  Cancel Claim
                </button>
              </div>
            )}
          />
        </section>

        <section className="panel anchor" id="returns" aria-label="Returns to collection points">
          <div className="section-title">
            <h3>
              <span className="section-icon pink"><ReturnIcon size={19} /></span>
              Returns
            </h3>
            <span className="count-pill pink">{returns.length}</span>
          </div>
          <p className="muted">Items returned by claimants. Confirm to restock.</p>
          <ClaimList
            claims={returns}
            emptyText="No returns are waiting to be confirmed."
            showVolunteer
            compact
            actions={(claim) => (
              <button type="button" disabled={busy} onClick={() => void acceptReturn(claim)}>
                {pending === `return-${claim.claimId}` ? <Spinner /> : <CheckIcon size={16} strokeWidth={2.6} />}
                Confirm Return
              </button>
            )}
          />
        </section>
      </div>

      <section className="panel anchor" id="coordinator-claims" aria-label="Claimed runs and checkpoints">
        <SectionTitle icon={TruckIcon}>Claimed runs</SectionTitle>
        <ClaimList claims={board.claims ?? []} emptyText="No claimed runs yet." showVolunteer progress />
      </section>

      <UnitPrices notify={notify} loadBoard={loadBoard} />
    </section>
  );
}

function UnitPrices({
  notify,
  loadBoard,
}: {
  notify: Notify;
  loadBoard: () => Promise<void>;
}) {
  const [prices, setPrices] = useState<UnitPrice[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const result = await fetchPrices();
      setPrices(result.prices);
    } catch (err) {
      notify.error(err instanceof Error ? err.message : "Could not load unit prices.");
    } finally {
      setLoaded(true);
    }
  }, [notify]);

  useEffect(() => {
    void load();
  }, [load]);

  async function save(price: UnitPrice) {
    const raw = drafts[price.itemType] ?? String(price.unitPrice);
    setBusy(price.itemType);
    try {
      const result = await updatePrice(price.itemType, Number(raw));
      await load();
      await loadBoard();
      await notify.saved(`Unit price for ${price.itemName} is now ${formatRupees(result.unitPrice)}.`);
      setDrafts((current) => {
        const next = { ...current };
        delete next[price.itemType];
        return next;
      });
    } catch (err) {
      notify.error(err instanceof Error ? err.message : "Could not update the unit price.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="panel anchor" id="unit-prices" aria-label="Unit prices">
      <SectionTitle icon={RupeeIcon}>Unit prices for rupee appeals</SectionTitle>
      <p className="muted">The appeal amount is the uncovered gap multiplied by the item’s unit price.</p>
      {!loaded ? (
        <Skeleton lines={3} />
      ) : prices.length === 0 ? (
        <p className="empty">No unit prices yet.</p>
      ) : (
        <ul className="cards price-grid">
          {prices.map((price) => (
            <li key={price.itemType} className="card price-card" data-price={price.itemType}>
              <div className="card-title">
                <strong className="item-name">{price.itemName}</strong>
                <span className="muted small">
                  {formatRupees(price.unitPrice)} · {price.source === "edited" ? "edited" : "default"}
                </span>
              </div>
              <div className="inline">
                <label>
                  Unit price (₹)
                  <input
                    inputMode="numeric"
                    value={drafts[price.itemType] ?? String(price.unitPrice)}
                    onChange={(event) =>
                      setDrafts((current) => ({ ...current, [price.itemType]: event.target.value }))
                    }
                    aria-label={`Unit price for ${price.itemName}`}
                  />
                </label>
                <button type="button" className="secondary" disabled={busy !== null} onClick={() => void save(price)}>
                  {busy === price.itemType ? <Spinner /> : <PencilIcon size={15} />}
                  {busy === price.itemType ? "Saving…" : "Save price"}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function CopyCodeButton({ code, notify }: { code: string; notify: Notify }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(code);
      } else {
        const area = document.createElement("textarea");
        area.value = code;
        document.body.appendChild(area);
        area.select();
        const ok = document.execCommand("copy");
        document.body.removeChild(area);
        if (!ok) throw new Error("copy failed");
      }
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      notify.error("Copying is unavailable here. Read the code to the volunteer.");
    }
  }
  return (
    <button type="button" className="secondary copy-code" onClick={() => void copy()}>
      {copied ? <CheckIcon size={16} strokeWidth={2.6} /> : <CopyIcon size={16} />}
      {copied ? "Copied" : "Copy code"}
    </button>
  );
}

function ShelterDesk({
  board,
  notify,
  loadBoard,
  activity,
}: {
  board: Board;
  notify: Notify;
  loadBoard: () => Promise<void>;
  activity: ActivityEntry[];
}) {
  const [shelterId, setShelterId] = useState<string>(SHELTERS[0].shelterId);
  const [itemType, setItemType] = useState("");
  const [dropCodes, setDropCodes] = useState<DropCode[]>([]);
  const [codesLoaded, setCodesLoaded] = useState(false);
  const [required, setRequired] = useState("1");
  const [urgent, setUrgent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});

  const shelterNeeds = useMemo(
    () => board.needs.filter((need) => need.shelterId === shelterId),
    [board.needs, shelterId],
  );
  const itemNames = knownItemNames(board);
  const shelterClaims = (board.claims ?? []).filter((claim) => claim.shelterId === shelterId);
  const shelterName = SHELTERS.find((shelter) => shelter.shelterId === shelterId)?.name ?? "Shelter";
  const shelterCodes = dropCodes.filter((code) => code.shelterId === shelterId);
  const shelterActivity = useMemo(() => {
    const relatedIds = new Set<string>([
      shelterId,
      ...shelterNeeds.map((need) => need.needId),
      ...shelterClaims.map((claim) => claim.claimId),
    ]);
    return activity.filter(
      (entry) =>
        entry.action !== "stock_added" &&
        entry.action !== "seeded" &&
        (relatedIds.has(entry.entityId) || entry.detail.includes(shelterName)),
    );
  }, [activity, shelterId, shelterNeeds, shelterClaims, shelterName]);

  const loadCodes = useCallback(async () => {
    try {
      const result = await fetchDropCodes();
      setDropCodes(result.dropCodes);
    } catch (err) {
      notify.error(err instanceof Error ? err.message : "Could not load drop codes.");
    } finally {
      setCodesLoaded(true);
    }
  }, [notify]);

  useEffect(() => {
    void loadCodes();
  }, [loadCodes, board]);

  async function run(key: string, action: () => Promise<void>) {
    setBusy(true);
    setPending(key);
    try {
      await action();
    } finally {
      setBusy(false);
      setPending(null);
    }
  }

  async function issueCode(code: DropCode) {
    await run(`code-${code.claimId}`, async () => {
      try {
        await reissueDropCode(code.claimId);
        await notify.saved(`${code.shelterName} issued a new drop code.`);
        await loadCodes();
      } catch (err) {
        const message = err instanceof Error ? err.message : "Could not issue a new drop code.";
        await loadBoard();
        await loadCodes();
        notify.error(message);
      }
    });
  }

  async function postNeed(event: FormEvent) {
    event.preventDefault();
    await run("post", async () => {
      try {
        const amount = Number(required);
        await createNeed({ shelterId, itemType, required: amount, urgent });
        await notify.saved(`Posted a need for ${itemLabel(itemType, amount, itemType.trim())}.`);
      } catch (err) {
        notify.error(err instanceof Error ? err.message : "Could not post the need.");
      }
    });
  }

  async function saveRequired(need: ShelterNeed) {
    const raw = drafts[need.needId] ?? String(need.required);
    await run(`need-${need.needId}`, async () => {
      try {
        const result = await updateNeed(need.needId, { required: Number(raw) });
        const splits = (result.adjustments ?? [])
          .map((item) =>
            item.instruction
              ? `${item.volunteerName}: ${item.instruction}`
              : `${item.volunteerName}: ${item.checkpointLabel}`,
          )
          .filter(Boolean);
        await notify.saved(
          [`Updated ${need.name} ${need.itemName || need.itemType} need to ${result.required}.`, ...splits].join(" "),
        );
      } catch (err) {
        notify.error(err instanceof Error ? err.message : "Could not update the need.");
      }
    });
  }

  async function raiseFunds(need: ShelterNeed) {
    await run(`appeal-${need.needId}`, async () => {
      try {
        const appeal = await openAppeal(need.needId);
        await notify.saved(
          `Opened a rupee appeal for ${itemLabel(need.itemType, appeal.gapQty, need.itemName)} at ${need.name}: ${formatRupees(appeal.amountInr)}.`,
        );
      } catch (err) {
        await loadBoard();
        notify.error(err instanceof Error ? err.message : "Could not open the appeal.");
      }
    });
  }

  async function toggleUrgent(need: ShelterNeed) {
    await run(`urgent-${need.needId}`, async () => {
      try {
        await updateNeed(need.needId, { urgent: !need.urgent });
        await notify.saved(
          need.urgent
            ? `Cleared urgent on ${need.name} ${need.itemName || need.itemType} need.`
            : `Marked ${need.name} ${need.itemName || need.itemType} need urgent.`,
        );
      } catch (err) {
        notify.error(err instanceof Error ? err.message : "Could not change urgency.");
      }
    });
  }

  return (
    <section className="desk shelter-desk anchor" id="shelter-top">
      <PageHeading
        title={`Welcome back, ${shelterName} Desk`}
        emoji="💜"
        subtitle="Post what the shelter needs tonight and mark urgent requests."
        actions={
          <label className="shelter-select">
            <span>Shelter</span>
            <select value={shelterId} onChange={(event) => setShelterId(event.target.value)}>
              {SHELTERS.map((shelter) => (
                <option key={shelter.shelterId} value={shelter.shelterId}>
                  {shelter.name}
                </option>
              ))}
            </select>
          </label>
        }
      />

      <div className="shelter-top-grid">
        <section className="panel form-panel anchor" id="post-need">
          <SectionTitle icon={PencilIcon}>Post a Need</SectionTitle>
          <p className="muted">Let donors know what your shelter needs most.</p>
          <form onSubmit={postNeed} className="form">
            <label>
              Shelter
              <select value={shelterId} onChange={(event) => setShelterId(event.target.value)} aria-label="Shelter for the new need">
                {SHELTERS.map((shelter) => (
                  <option key={shelter.shelterId} value={shelter.shelterId}>
                    {shelter.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Item needed
              <span className="input-with-icon">
                <TagIcon size={17} />
                <input
                  list="shelter-items"
                  value={itemType}
                  maxLength={60}
                  placeholder="For example rice, soap bars, or medicines"
                  onChange={(event) => setItemType(event.target.value)}
                  aria-label="Item name"
                  required
                />
              </span>
              <ItemNameOptions id="shelter-items" names={itemNames} />
            </label>
            <div className="field">
              <span className="field-label">Quantity</span>
              <QuantityStepper value={required} onChange={setRequired} label="Required quantity" />
            </div>
            <label className="check">
              <input
                type="checkbox"
                checked={urgent}
                onChange={(event) => setUrgent(event.target.checked)}
              />
              Mark as urgent
            </label>
            <button type="submit" disabled={busy}>
              {pending === "post" ? <Spinner /> : <SendIcon size={17} />}
              {pending === "post" ? "Saving…" : "Post Need"}
            </button>
            <p className="muted small center">This will be visible to donors right away.</p>
          </form>
        </section>

        <section className="panel anchor" id="open-needs">
          <SectionTitle icon={ListIcon}>Open Needs</SectionTitle>
          <h4 className="sr-only">Open needs for this shelter</h4>
          {shelterNeeds.length === 0 ? (
            <p className="empty">No shelter needs posted yet.</p>
          ) : (
            <ul className="cards rows need-rows">
              {shelterNeeds.map((need) => (
                <li
                  key={need.needId}
                  className={`card row-card need-row color-${need.color ?? (need.urgent ? "red" : "amber")}`}
                  data-need={need.needId}
                >
                  <div className="row-main">
                    <span className={`row-icon tone-${need.color ?? (need.urgent ? "red" : "amber")}`} aria-hidden="true">
                      <BoxIcon size={20} />
                    </span>
                    <div className="row-text">
                      <div className="card-title">
                        <strong>{itemLabel(need.itemType, need.required, need.itemName)}</strong>
                        <span className="badges">
                          <span className={`badge color-badge ${need.color ?? "amber"}`}>{colorLabel(need.color)}</span>
                          {need.urgent ? (
                            <span className="badge urgent-badge">
                              <FlameIcon size={13} /> Urgent
                            </span>
                          ) : (
                            <span className="badge quiet">Not urgent</span>
                          )}
                        </span>
                      </div>
                      <p className="muted small">
                        Outstanding <strong>{need.outstanding}</strong> · Reserved {need.reserved} · Received {need.received}
                      </p>
                      {need.outstanding > 0 && need.uncoveredSince && (
                        <p className="muted small">Uncovered for {need.uncoveredHours ?? 0} hours</p>
                      )}
                    </div>
                  </div>
                  <div className="need-controls">
                    <label>
                      Required
                      <input
                        inputMode="numeric"
                        value={drafts[need.needId] ?? String(need.required)}
                        onChange={(event) =>
                          setDrafts((current) => ({ ...current, [need.needId]: event.target.value }))
                        }
                        aria-label={`Required ${need.itemType} for ${need.name}`}
                      />
                    </label>
                    <button type="button" className="secondary" disabled={busy} onClick={() => void saveRequired(need)}>
                      {pending === `need-${need.needId}` ? <Spinner /> : <PencilIcon size={15} />}
                      Update quantity
                    </button>
                    <button
                      type="button"
                      className="secondary"
                      disabled={busy}
                      onClick={() => void toggleUrgent(need)}
                    >
                      {pending === `urgent-${need.needId}` ? <Spinner /> : <FlameIcon size={15} />}
                      {need.urgent ? "Clear urgent" : "Mark urgent"}
                    </button>
                  </div>
                  <ShareButtons
                    title={`${need.name} needs ${need.itemName || need.itemType}`}
                    text={alertTextFor(
                      board,
                      need.needId,
                      `${need.name} in ${need.area} needs ${itemLabel(need.itemType, need.outstanding, need.itemName)}.`,
                    )}
                    path={publicNeedPath(need.needId)}
                  />
                  {(() => {
                    const gap = board.gaps?.find((item) => item.needId === need.needId);
                    if (!gap || gap.gapQty <= 0) {
                      return gap?.appealOpened ? (
                        <p className="muted">
                          The gap is covered. <a href={gap.appealPath}>Open the appeal page</a>
                        </p>
                      ) : null;
                    }
                    return (
                      <div className="appeal-box" data-gap={need.needId}>
                        <p>
                          <RupeeIcon size={16} className="inline-icon" /> Donated stock cannot cover{" "}
                          <strong>{itemLabel(need.itemType, gap.gapQty, need.itemName)}</strong>. At{" "}
                          {formatRupees(gap.unitPrice)} each, the gap is <strong>{formatRupees(gap.amountInr)}</strong>.
                        </p>
                        <button type="button" className="blue-button" disabled={busy} onClick={() => void raiseFunds(need)}>
                          {pending === `appeal-${need.needId}` ? <Spinner /> : <RupeeIcon size={16} />}
                          Raise funds for this gap
                        </button>
                        {gap.appealOpened && (
                          <ShareButtons
                            title={`${need.name} ${need.itemName || need.itemType} appeal`}
                            text={`${need.name} still needs ${itemLabel(need.itemType, gap.gapQty, need.itemName)}. The gap is ${formatRupees(gap.amountInr)}.`}
                            path={gap.appealPath}
                            shareLabel="Share appeal"
                          />
                        )}
                      </div>
                    );
                  })()}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <div className="desk-columns">
        <section className="panel anchor drop-codes" id="drop-codes" aria-label="Drop codes">
          <SectionTitle icon={QrIcon}>Drop codes</SectionTitle>
          <p className="muted">
            Give this code to the volunteer when the delivery arrives. The volunteer enters it to confirm receipt. Each delivery has its own code.
          </p>
          {!codesLoaded ? (
            <Skeleton lines={3} />
          ) : shelterCodes.length === 0 ? (
            <p className="empty">No drop codes yet. A code is created when pickup is confirmed.</p>
          ) : (
            <ul className="cards">
              {shelterCodes.map((code) => (
                <li key={code.claimId} className="card drop-code-card" data-drop-code={code.claimId}>
                  <div className="card-title">
                    <strong>
                      {code.pointName} to {code.shelterName}
                    </strong>
                    <span className="checkpoint">{code.checkpointLabel}</span>
                  </div>
                  <p className="muted small">
                    Volunteer: {code.volunteerName} · {itemLabel(code.itemType, code.qty, code.itemName)}
                  </p>
                  <div className="drop-code-row">
                    <p className="drop-code" data-field="dropCode">
                      {code.code}
                    </p>
                    <CopyCodeButton code={code.code} notify={notify} />
                  </div>
                  {code.locked ? (
                    <div className="inline">
                      <p className="locked">This drop code is locked after 5 wrong attempts.</p>
                      <button type="button" disabled={busy} onClick={() => void issueCode(code)}>
                        {pending === `code-${code.claimId}` ? <Spinner /> : null}
                        Issue new code
                      </button>
                    </div>
                  ) : (
                    code.failedCodeAttempts > 0 && (
                      <p className="muted">
                        Wrong attempts: {code.failedCodeAttempts} of 5
                      </p>
                    )
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="panel anchor" id="incoming-claims" aria-label="Incoming claims">
          <div className="section-title">
            <h3>
              <span className="section-icon blue"><PeopleIcon size={19} /></span>
              Incoming Claims
            </h3>
            <span className="count-pill blue">{shelterClaims.filter((claim) => ACTIVE_RUN.has(claim.checkpoint)).length}</span>
          </div>
          <ClaimList claims={shelterClaims} emptyText="No incoming claims yet." showVolunteer compact progress />
        </section>
      </div>

      <ShelterActivity activity={shelterActivity} />
    </section>
  );
}
