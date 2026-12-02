/**
 * HOME
 *
 * Top to bottom:
 *
 *   · the shop, the bell and who is signed in
 *   · a greeting, and one suggestion when there is something worth doing now
 *     (a shift left open a long time: count the drawer and close it)
 *   · Sales for today / the week / the month, with profit and the change on the
 *     period before, and bars by time of day (or day, or five-day stretch)
 *   · four actions: New sale, Receive, Purchase, Expense (per edition)
 *   · Needs you — only what needs doing: restock, credit past due, approvals…
 *   · where the money is: drawer, bank & mobile, owed to you, you owe
 *   · did the period pay: sales, cost of goods, gross, expenses, net, as bars
 *   · best sellers, and the latest sales
 *
 * Every figure comes from the books, and each block needs its own permission
 * under Users & roles, as before. Quick add floats above the tab bar.
 */
import { useFocusedBook } from '../data/useFocusedBook';
import React, { useEffect, useMemo, useState } from 'react';
import { View, Text } from 'react-native';
import ScrollView from '../components/KeyScroll';
import { Pressable } from '../components/Press';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme, fonts } from '../theme';
import { SaljoeNotices, SaljoeSignup, useSaljoeSignup } from '../components/SaljoeHub';
import { useAppData } from '../data/AppDataContext';
import { canFor } from '../data/perms';
import { Banner } from '../components/ui';
import { Icon, IconName } from '../components/icons';
import { useGo } from '../nav/navigate';
import { PLAY_BUILD } from '../data/store';
import { QuickSheet } from '../components/Quick';
import { useDueReminders, ReminderRow, RemindSheet } from '../components/Reminders';
import { FAB, useHideOnScroll } from '../components/ui';
import { access, accessDaysLeft, queueStuck, shiftTotals } from '../data/logic';
import { words } from '../data/restaurant';
import { editionOf } from '../data/editions';
import { GP } from '../components/GpBrand';
import {
  periodRange, plural, startOfDay, endOfDay, daysAgo, inRange, ageOfDays,
} from '../data/helpers';

type Period = 'today' | 'week' | 'month';
const PERIODS: { v: Period; l: string }[] = [
  { v: 'today', l: 'Today' },
  { v: 'week', l: 'Week' },
  { v: 'month', l: 'Month' },
];
const PERIOD_WORDS: Record<Period, { title: string; vs: string }> = {
  today: { title: 'Sales today', vs: 'vs yesterday' },
  week: { title: 'Sales this week', vs: 'vs the week before' },
  month: { title: 'Sales this month', vs: 'vs the month before' },
};

/** How many of each list is worth showing before it becomes a page of its own. */
const TODO_SHOWN = 3;
const REMIND_SHOWN = 4;
const RECENT_SHOWN = 3;
const TOP_SHOWN = 5;
/** A shift open this long earns the suggestion to count the drawer and close it. */
const LONG_SHIFT_HOURS = 6;
/** Suggestions waved away with "Not now", for as long as the app is open. */
const notNow = new Set<string>();

/* ---------------------------------------------------------------- */

const DAY_SHORT = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
const DAY_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const shortDate = (t: number) => new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

/**
 * The stretches the bars are drawn over for a period, oldest first: the day in
 * five slots (the first takes everything before 9 am, the last everything
 * after 6 pm), the week by day, the month in six five-day stretches.
 */
export function trendPoints(period: Period, now = Date.now()): { from: number; to: number; label: string; name: string }[] {
  if (period === 'today') {
    const start = startOfDay(now);
    const h = (n: number) => start + n * 3600000;
    return [
      { from: start, to: h(9) - 1, label: '6–9am', name: 'Before 9 am' },
      { from: h(9), to: h(12) - 1, label: '9–12', name: '9 am – 12 noon' },
      { from: h(12), to: h(15) - 1, label: '12–3pm', name: '12 noon – 3 pm' },
      { from: h(15), to: h(18) - 1, label: '3–6pm', name: '3 pm – 6 pm' },
      { from: h(18), to: endOfDay(now), label: '6–9pm', name: 'After 6 pm' },
    ];
  }
  if (period === 'week') {
    return Array.from({ length: 7 }, (_, i) => {
      const day = daysAgo(6 - i);
      const w = new Date(day).getDay();
      return { from: startOfDay(day), to: endOfDay(day), label: DAY_SHORT[w], name: DAY_LONG[w] + ' ' + shortDate(day) };
    });
  }
  // the last 30 days in six stretches of five
  return Array.from({ length: 6 }, (_, i) => {
    const from = startOfDay(daysAgo(29 - i * 5));
    const to = endOfDay(daysAgo(25 - i * 5));
    return { from, to, label: shortDate(from).toUpperCase(), name: shortDate(from) + ' – ' + shortDate(to) };
  });
}

/** 1284500 → 1.3M, 212400 → 212K: the figures over the bars. */
const compact = (n: number) => {
  const a = Math.abs(n);
  if (a >= 1e6) return (n / 1e6).toFixed(a >= 1e7 ? 0 : 1).replace(/\.0$/, '') + 'M';
  if (a >= 1e3) return Math.round(n / 1e3) + 'K';
  return String(Math.round(n));
};
const initialsOf = (n: string) => String(n || '?').trim().split(/\s+/).slice(0, 2).map((w) => (w[0] || '').toUpperCase()).join('') || '?';
const greeting = () => { const h = new Date().getHours(); return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'; };

/* ---------------------------------------------------------------- */

function Card({ children, style }: { children: React.ReactNode; style?: any }) {
  const { colors } = useTheme();
  return <View style={[{ backgroundColor: colors.surface, borderRadius: 8, borderWidth: 1, borderColor: colors.line }, style]}>{children}</View>;
}

function SectionHead({ title, action, onAction, right }: { title: string; action?: string; onAction?: () => void; right?: React.ReactNode }) {
  const { colors } = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 9, paddingHorizontal: 2, minHeight: 28 }}>
      <Text style={{ fontFamily: fonts.uiBold, fontSize: 15, color: colors.ink }}>{title}</Text>
      {right}
      {action ? (
        <Pressable onPress={onAction} hitSlop={10} accessibilityRole="link" style={{ minHeight: 32, justifyContent: 'center' }}>
          <Text style={{ fontFamily: fonts.uiSemi, fontSize: 13, color: GP.blue }}>{action}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

function PeriodSwitch({ value, onChange }: { value: Period; onChange: (v: Period) => void }) {
  const { colors } = useTheme();
  return (
    <View style={{ flexDirection: 'row', backgroundColor: colors.sunk, borderRadius: 8, padding: 3 }}>
      {PERIODS.map((p) => {
        const on = p.v === value;
        return (
          <Pressable key={p.v} onPress={() => onChange(p.v)} accessibilityRole="tab" accessibilityState={{ selected: on }}
            style={{ paddingVertical: 6, paddingHorizontal: 13, borderRadius: 6, backgroundColor: on ? colors.surface : 'transparent', minHeight: 32, justifyContent: 'center' }}>
            <Text style={{ fontFamily: on ? fonts.uiBold : fonts.uiSemi, fontSize: 12.5, color: on ? colors.ink : colors.faint }}>{p.l}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** Bars by slot, the figure over each; the busiest in orange, a tapped one picked. */
function SlotBars({ days, selected, onSelect }: { days: { v: number; label: string; name: string }[]; selected: number | null; onSelect: (i: number) => void }) {
  const { colors } = useTheme();
  const max = Math.max(1, ...days.map((d) => d.v));
  const top = days.reduce((b, d, i) => (d.v > days[b].v ? i : b), 0);
  const H = 96;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 6, height: H + 38 }}>
      {days.map((d, i) => {
        const busiest = d.v > 0 && i === top;
        const picked = selected === i;
        return (
          <Pressable key={d.label + i} onPress={() => onSelect(i)} accessibilityRole="button"
            accessibilityLabel={'Show ' + d.name} accessibilityState={{ selected: picked }}
            style={{ flex: 1, alignItems: 'center', justifyContent: 'flex-end', height: '100%' }}>
            <Text numberOfLines={1} style={{ fontFamily: fonts.uiBold, fontSize: 10.5, color: d.v ? colors.ink : colors.faint, marginBottom: 4 }}>{d.v ? compact(d.v) : '0'}</Text>
            <View style={{
              width: '78%', maxWidth: 34, height: Math.max(3, (d.v / max) * H), borderRadius: 4,
              backgroundColor: busiest ? GP.orange : d.v ? GP.blue : colors.line,
              opacity: selected != null && !picked ? 0.45 : 1,
            }} />
            <Text numberOfLines={1} style={{ fontFamily: picked ? fonts.uiBold : fonts.uiSemi, fontSize: 10.5, color: picked ? colors.ink : colors.faint, marginTop: 6 }}>{d.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function MoneyTile({ label, value, tone, note, warn, onPress }: {
  label: string; value: string; tone: 'good' | 'warn'; note?: string; warn?: string; onPress: () => void;
}) {
  const { colors } = useTheme();
  return (
    <Pressable onPress={onPress} style={{ flex: 1 }} accessibilityRole="button" accessibilityLabel={label + ', ' + value}>
      <Card style={{ padding: 14, gap: 8, minHeight: 92 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <View style={{ width: 10, height: 10, borderRadius: 2, backgroundColor: tone === 'good' ? GP.green : GP.orange }} />
          <Text numberOfLines={1} style={{ flex: 1, fontFamily: fonts.uiSemi, fontSize: 12.5, color: colors.faint }}>{label}</Text>
        </View>
        <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7} style={{ fontFamily: fonts.uiExtra, fontSize: 16, color: colors.ink, letterSpacing: -0.2 }}>{value}</Text>
        {warn ? <Text numberOfLines={1} style={{ fontFamily: fonts.uiSemi, fontSize: 12, color: colors.danger }}>{warn}</Text>
          : note ? <Text numberOfLines={1} style={{ fontFamily: fonts.ui, fontSize: 12, color: colors.faint }}>{note}</Text> : null}
      </Card>
    </Pressable>
  );
}

type Need = { t: string; sub: string; route: string; params?: Record<string, unknown>; icon: IconName; fg: string; bg: string };

/* ---------------------------------------------------------------- */

export default function DashboardScreen() {
  const go = useGo();
  /* The SALJOE TECH sign-up and notices live here and ONLY here. A notice
     over a sale being rung up costs somebody a sale. */
  const [needsSaljoe, setNeedsSaljoe] = useSaljoeSignup();
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const {
    db: dbLive, money, me, stockOf, party, partyBalance, accountBalance, dueRecurring,
  } = useAppData();
  // while another screen is in front, Home keeps its figures and works them out again only on coming back
  const db = useFocusedBook(dbLive);
  const plan = db ? access(db) : 'paid';
  const daysLeft = db ? accessDaysLeft(db) : null;
  const [period, setPeriod] = useState<Period>('today');
  /** A slot picked on the bars; its figures replace the period's until cleared. */
  const [dayPick, setDayPick] = useState<number | null>(null);
  const [quick, setQuick] = useState(false);
  const [, bump] = useState(0);
  /* looks again every few seconds while changes are queued, so a send that stalls is shown */
  const [nowTick, setNowTick] = useState(Date.now());
  const queuedNow = db?.queue.length || 0;
  useEffect(() => {
    if (!queuedNow) return;
    const t = setInterval(() => setNowTick(Date.now()), 5000);
    return () => clearInterval(t);
  }, [queuedNow]);
  const fab = useHideOnScroll();
  /** The customer a payment reminder is being written for. */
  const [remind, setRemind] = useState<string | null>(null);
  /** Who has invoices open, as the reminder settings say. */
  const dueList = useDueReminders();

  const role = db?.session.role;
  const can = (k: any) => canFor(role, k);
  /** A Home figure: the role must see Home, and that figure, in Users & roles. */
  const see = (k: string) => can('dashboard.view') && can(k);

  const d = useMemo(() => {
    if (!db) return null;
    const R = periodRange(period);
    const live = db.sales.filter((s) => s.status !== 'void');
    const ss = live.filter((s) => inRange(s.ts, R.from, R.to));
    const prev = live.filter((s) => inRange(s.ts, R.prev.from, R.prev.to));
    const total = ss.reduce((a, s) => a + s.total, 0);
    const prevTotal = prev.reduce((a, s) => a + s.total, 0);
    const delta = prevTotal ? Math.round(((total - prevTotal) / prevTotal) * 100) : 0;

    // the same figures as Customer and Supplier statements (customers in credit taken off, suppliers paid ahead too)
    let owed = 0, owedBy = 0;
    db.parties.forEach((p) => { if (p.type !== 'supplier') { const b = partyBalance(p.id); owed += b; if (b > 0) owedBy++; } });
    const lateSales = db.sales.filter((s) => s.due > 0 && s.status !== 'void' && ageOfDays(s.ts) > 30);
    const overdue = lateSales.reduce((a, s) => a + s.due, 0);
    const cash = accountBalance('acc_cash');
    // the other places money sits, and what the shop itself owes
    const banked = (db.accounts || []).filter((a) => a.id !== 'acc_cash').reduce((t, a) => t + accountBalance(a.id), 0);
    let owing = 0, owingTo = 0;
    (db.parties || []).forEach((p) => { if (p.type === 'supplier') { const b = -partyBalance(p.id); owing += b; if (b > 0) owingTo++; } });

    // did the period pay: what was sold, less what it cost and what was spent
    const revenue = ss.reduce((a, s) => a + (s.total - (s.tax || 0)), 0);
    const cogs = ss.reduce((a, s) => a + (s.cogs || 0), 0);
    const spent = (db.entries || [])
      .filter((e) => e.direction === 'out' && e.category !== 'Transfer' && inRange(e.ts, R.from, R.to))
      .reduce((a, e) => a + e.amount, 0);
    const gross = revenue - cogs;
    const net = gross - spent;

    // what sold best in the period, by takings
    const byItem = new Map<string, { name: string; qty: number; value: number }>();
    ss.forEach((s) => (s.lines || []).forEach((l: any) => {
      const k = l.productId || l.name;
      const x = byItem.get(k) || { name: l.name || (db.products || []).find((p) => p.id === l.productId)?.name || 'Item', qty: 0, value: 0 };
      x.qty += l.qty || 0;
      x.value += (l.qty || 0) * (l.price || 0);
      byItem.set(k, x);
    }));
    const top = [...byItem.values()].sort((a, b) => b.value - a.value).slice(0, TOP_SHOWN);

    const stocked = (db.products || []).filter((p) => p.active && p.kind !== 'service');
    const stockValue = stocked.reduce((a, p) => a + Math.max(0, stockOf(p)) * (p.cost || 0), 0);
    const outOf = stocked.filter((p) => stockOf(p) <= 0).length;

    const days = trendPoints(period).map((b) => {
      const those = live.filter((s) => inRange(s.ts, b.from, b.to));
      return { ...b, v: those.reduce((a, s) => a + s.total, 0), n: those.length };
    });

    // Settings → "Warn when stock runs low"; services have no shelf to run low
    const low = db.settings.lowStockAlerts === false
      ? [] : db.products.filter((p) => p.active && p.kind !== 'service' && stockOf(p) <= p.reorder);
    const openCounts = (db.stockTakes || []).filter((s) => s.status === 'open').length;
    const openQuotes = (db.estimates || []).filter((e) => e.status === 'open');
    const due = dueRecurring();
    const approvals = ((db as any).approvals || []).filter((x: any) => x.status === 'pending').length;

    // ordered by what costs the shop most to leave alone
    const todo: Need[] = [];
    if (lateSales.length) todo.push({ t: plural(lateSales.length, 'credit sale') + ' past due', sub: money(overdue) + ' unpaid after 30 days', route: 'Sales', icon: 'clock', fg: colors.danger, bg: colors.dangerSoft });
    if (approvals && can('profiles.manage')) todo.push({ t: plural(approvals, 'approval') + ' waiting', sub: 'Staff waiting on your go-ahead', route: 'Approvals', icon: 'shield', fg: GP.blue, bg: colors.accentSoft });
    if (low.length) todo.push({ t: plural(low.length, 'item') + ' to restock', sub: 'At or under the reorder level', route: 'ItemsTab', icon: 'box', fg: GP.orange, bg: colors.warnSoft });
    if (due.length) todo.push({ t: plural(due.length, 'recurring sale') + ' due', sub: 'Ready to bill', route: 'Recurring', icon: 'calendar', fg: GP.blue, bg: colors.accentSoft });
    if (openCounts) todo.push({ t: 'A stock count is still open', sub: 'Finish it so stock is right', route: 'StockTakes', icon: 'check', fg: GP.orange, bg: colors.warnSoft });
    if (openQuotes.length) todo.push({ t: plural(openQuotes.length, 'quotation') + ' open', sub: 'Follow up or turn into a sale', route: 'Estimates', icon: 'doc', fg: GP.blue, bg: colors.accentSoft });

    const alerts = low.length + lateSales.length
      + (db.claims || []).filter((c) => c.status === 'open').length + due.length;

    return {
      R, count: ss.length, total, prevTotal, delta,
      owed, owedBy, overdue, cash, days, todo, alerts,
      banked, owing, owingTo, revenue, cogs, spent, gross, net, top, stockValue, outOf,
      stockedCount: stocked.length, lowCount: low.length,
      recent: live.slice(-RECENT_SHOWN).reverse(),
    };
  }, [db, period]);

  if (!db || !d) return <View style={{ flex: 1, backgroundColor: colors.bg }} />;

  const online = db.session.online !== false;
  const queued = db.queue.length;
  const user = me();
  const picked = dayPick != null ? d.days[dayPick] : null;
  const shownTotal = picked ? picked.v : d.total;
  const shownCount = picked ? picked.n : d.count;
  const average = shownCount ? shownTotal / shownCount : 0;
  const ed = editionOf(db);
  const seeProfit = can('reports') && see('dashboard.view_gross_profit') && can('inventory.view_profit');
  const seeExpenses = see('dashboard.view_total_expenses');

  /* the suggestion: a shift left open a long time */
  const branch = (db.session as any).warehouse;
  const openShift = ((db as any).shifts || []).find((s: any) => !s.closedAt && (!branch || !s.branch || s.branch === branch));
  const shiftHours = openShift ? (Date.now() - new Date(openShift.openedAt).getTime()) / 3600000 : 0;
  const showShift = !!openShift && shiftHours >= LONG_SHIFT_HOURS && can('shifts.close') && !notNow.has(openShift.id);
  let drawer: number | null = null;
  if (showShift && (role === 'owner' || can('shifts.expected'))) { try { drawer = shiftTotals(db, openShift).expected; } catch { drawer = null; } }
  const hm = Math.floor(shiftHours) + ' h ' + Math.round((shiftHours % 1) * 60) + ' min';

  /* the four actions, per edition; the first is the one done all day */
  type Act = { l: string; i: IconName; r: string; p?: Record<string, unknown>; ok: boolean; fg: string; bg: string };
  const tone = { orange: [GP.orange, colors.warnSoft], green: [GP.green, colors.goodSoft], blue: [GP.blue, colors.accentSoft] } as const;
  const act = (l: string, i: IconName, r: string, p: Record<string, unknown> | undefined, ok: boolean, t: keyof typeof tone): Act => ({ l, i, r, p, ok, fg: tone[t][0], bg: tone[t][1] });
  const actions: Act[] = (ed === 'hotel' ? [
    act('Reception', 'chair', 'FrontDesk', undefined, can('hotel.view'), 'orange'),
    act('New booking', 'calendar', 'BookingEdit', undefined, can('hotel.book'), 'blue'),
    act('New order', 'food', 'Order', undefined, can('sales.create'), 'green'),
  ] : ed === 'restaurant' ? [
    act('New order', 'food', 'Order', undefined, can('sales.create'), 'orange'),
    act('Kitchen', 'food', 'KitchenDisplay', undefined, can('restaurant.kitchen'), 'blue'),
    act('Menu', 'menu', 'MenuEditor', undefined, can('inventory.edit'), 'green'),
    act('Expense', 'up', 'EntryNew', { direction: 'out' }, can('expenses.create'), 'orange'),
  ] : ed === 'pharmacy' ? [
    act('New sale', 'till', 'NewSale', undefined, can('sales.create'), 'orange'),
    act('Receive', 'down', 'PaymentNew', { direction: 'in' }, can('finance.create'), 'green'),
    act('Purchase', 'cart', 'PurchaseNew', undefined, can('purchases.create'), 'blue'),
    act('Add drug', 'plus', 'ProductDetail', undefined, can('inventory.create'), 'orange'),
  ] : [
    act(words(db).newSale, 'till', 'NewSale', undefined, can('sales.create'), 'orange'),
    act('Receive', 'down', 'PaymentNew', { direction: 'in' }, can('finance.create'), 'green'),
    act('Purchase', 'cart', 'PurchaseNew', undefined, can('purchases.create'), 'blue'),
    act('Expense', 'up', 'EntryNew', { direction: 'out' }, can('expenses.create'), 'orange'),
  ]).filter((a) => a.ok);

  /* what each trade must not miss joins Needs you: open tickets, drugs about to expire */
  const needs: Need[] = [...d.todo];
  if (ed === 'restaurant' || ed === 'hotel') {
    const open = (db.tickets || []).filter((t) => t.status === 'open');
    if (open.length) {
      const v = open.reduce((n, t) => n + t.lines.reduce((a, l) => a + l.qty * l.price, 0), 0);
      needs.unshift({ t: plural(open.length, 'open ticket'), sub: money(v) + ' not yet paid', route: 'Order', icon: 'receipt', fg: GP.orange, bg: colors.warnSoft });
    }
  }
  if (ed === 'pharmacy') {
    const soon = Date.now() + 90 * 864e5;
    const lots = db.products.flatMap((p) => (p.batches || []).filter((b) => b.qty > 0 && b.expiry && new Date(b.expiry).getTime() <= soon));
    if (lots.length) {
      const gone = lots.filter((b) => new Date(b.expiry!).getTime() < Date.now()).length;
      needs.unshift({ t: (gone ? gone + ' expired · ' : '') + (lots.length - gone) + ' expiring soon', sub: 'Batches within 90 days', route: 'Batches', icon: 'alert', fg: gone ? colors.danger : GP.orange, bg: gone ? colors.dangerSoft : colors.warnSoft });
    }
  }

  const profitRows = [
    { l: 'Sales (net of tax)', v: d.revenue, c: GP.blue },
    { l: 'Cost of goods', v: d.cogs, c: colors.lineHard, minus: true },
    { l: 'Gross profit', v: d.gross, c: GP.green },
    ...(seeExpenses ? [{ l: 'Expenses', v: d.spent, c: GP.orange, minus: true }, { l: 'Net profit', v: d.net, c: GP.green, bold: true }] : []),
  ] as { l: string; v: number; c: string; minus?: boolean; bold?: boolean }[];
  const profitMax = Math.max(1, ...profitRows.map((r) => Math.abs(r.v)));
  const topMax = Math.max(1, ...d.top.map((t) => t.value));

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      {/* the app bar: shop, bell, who is signed in */}
      <View style={{ paddingTop: insets.top + 8, paddingBottom: 10, paddingHorizontal: 16, backgroundColor: colors.bg, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <Text numberOfLines={1} style={{ flex: 1, fontFamily: fonts.uiExtra, fontSize: 18, color: colors.ink, letterSpacing: -0.3 }}>{db.firm.name}</Text>
        <Pressable onPress={() => go('Notifications')} accessibilityRole="button" accessibilityLabel={d.alerts ? `Notifications, ${d.alerts} new` : 'Notifications'}
          style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
          <Icon name="bell" size={24} color={colors.ink} />
          {d.alerts ? (
            <View style={{ position: 'absolute', top: 6, right: 5, minWidth: 17, height: 17, paddingHorizontal: 4, borderRadius: 99, backgroundColor: GP.orange, alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: colors.bg }}>
              <Text style={{ color: '#fff', fontFamily: fonts.uiBold, fontSize: 10 }}>{d.alerts > 9 ? '9+' : d.alerts}</Text>
            </View>
          ) : null}
        </Pressable>
        <Pressable onPress={() => go('PinLock')} accessibilityRole="button" accessibilityLabel={'Lock, or switch from ' + (user?.name || 'this profile')}
          style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
          <View style={{ width: 34, height: 34, borderRadius: 17, backgroundColor: GP.navy, alignItems: 'center', justifyContent: 'center' }}>
            <Text style={{ fontFamily: fonts.uiBold, fontSize: 13, color: '#fff' }}>{initialsOf(user?.name || '?')}</Text>
          </View>
        </Pressable>
      </View>

      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 110 }} onScroll={fab.onScroll} scrollEventThrottle={64}>
        {/* Shown only when it is something to act on. */}
        {plan === 'trialOver' || plan === 'lapsed' ? (
          <Pressable onPress={() => go('Licence')} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, margin: 16, marginBottom: 2, padding: 14, borderRadius: 8, backgroundColor: colors.dangerSoft }}>
            <Icon name="lock" size={18} color={colors.danger} />
            <View style={{ flex: 1 }}>
              <Text style={{ fontFamily: fonts.uiBold, fontSize: 14, color: colors.danger }}>{plan === 'trialOver' ? 'Your free trial has ended' : 'Your plan has run out'}</Text>
              <Text style={{ fontFamily: fonts.ui, fontSize: 12.5, color: colors.danger, marginTop: 2 }}>Nothing new can be added and sync is paused.{PLAY_BUILD ? '' : ' Tap to choose a plan.'}</Text>
            </View>
            <Icon name="chev" size={17} color={colors.danger} />
          </Pressable>
        ) : plan === 'trial' && daysLeft !== null && daysLeft <= 3 ? (
          <Pressable onPress={() => go('Licence')} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, margin: 16, marginBottom: 2, padding: 14, borderRadius: 8, backgroundColor: colors.accentSoft }}>
            <Icon name="gift" size={18} color={GP.blue} />
            <Text style={{ flex: 1, fontFamily: fonts.uiSemi, fontSize: 12.5, color: GP.blue }}>
              {daysLeft <= 0 ? 'Your trial ends today' : plural(daysLeft, 'day') + ' left of your free trial'}.{PLAY_BUILD ? '' : ' Choose a plan to keep adding sales.'}
            </Text>
            <Icon name="chev" size={17} color={GP.blue} />
          </Pressable>
        ) : null}
        {/* SALJOE TECH: the sign-up once, then product news. Below the licence warning on purpose: a
            lapsed licence matters more to a shopkeeper than our product
            news does. */}
        <View style={{ marginHorizontal: 16, marginTop: 14 }}>
          {needsSaljoe
            ? <SaljoeSignup onDone={() => setNeedsSaljoe(false)} />
            : <SaljoeNotices />}
        </View>
        {!online ? (
          <Banner tone="w" icon="cloud" text={'Now offline — ' + plural(queued, 'change') + ' waiting to go up'} />
        ) : queued && queueStuck(db, nowTick) ? (
          <Banner tone="g" icon="cloud" text={plural(queued, 'change') + ' waiting to go up'} />
        ) : null}

        <Text style={{ paddingHorizontal: 18, paddingTop: 6, fontFamily: fonts.uiBold, fontSize: 20, color: colors.ink, letterSpacing: -0.3 }}>
          {greeting()}{user?.name ? ', ' + user.name.split(/\s+/)[0] : ''}
        </Text>

        {/* the suggestion */}
        {showShift ? (
          <View style={{ paddingHorizontal: 16, paddingTop: 12 }}>
            <Card style={{ padding: 16, gap: 10, borderLeftWidth: 3, borderLeftColor: GP.orange }}>
              <Text style={{ fontFamily: fonts.uiBold, fontSize: 11.5, letterSpacing: 0.6, color: GP.orange }}>SUGGESTION</Text>
              <Text style={{ fontFamily: fonts.ui, fontSize: 14, lineHeight: 20, color: colors.ink }}>
                Your shift has been open {hm}. Count the drawer{drawer != null ? ' (' + money(drawer) + ')' : ''} and close it before you hand over.
              </Text>
              <View style={{ flexDirection: 'row', gap: 10 }}>
                <Pressable onPress={() => go('Shift', { close: true })} accessibilityRole="button"
                  style={({ pressed }) => ({ minHeight: 44, paddingHorizontal: 18, borderRadius: 6, backgroundColor: GP.navy, justifyContent: 'center', opacity: pressed ? 0.85 : 1 })}>
                  <Text style={{ fontFamily: fonts.uiBold, fontSize: 13.5, color: '#fff' }}>Close shift</Text>
                </Pressable>
                <Pressable onPress={() => { notNow.add(openShift.id); bump((n) => n + 1); }} accessibilityRole="button"
                  style={({ pressed }) => ({ minHeight: 44, paddingHorizontal: 18, borderRadius: 6, borderWidth: 1, borderColor: colors.line, backgroundColor: pressed ? colors.sunk : colors.surface, justifyContent: 'center' })}>
                  <Text style={{ fontFamily: fonts.uiBold, fontSize: 13.5, color: colors.ink }}>Not now</Text>
                </Pressable>
              </View>
            </Card>
          </View>
        ) : null}

        {/* sales */}
        {see('dashboard.view_total_sales') ? (
          <View style={{ paddingHorizontal: 16, paddingTop: 12 }}>
            <Card style={{ padding: 16 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <Text numberOfLines={1} style={{ flex: 1, fontFamily: fonts.uiSemi, fontSize: 13, color: colors.faint }}>{picked ? 'Sales · ' + picked.name : PERIOD_WORDS[period].title}</Text>
                <PeriodSwitch value={period} onChange={(p) => { setPeriod(p); setDayPick(null); }} />
              </View>
              <Text testID="takings" numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7} style={{ fontFamily: fonts.uiExtra, fontSize: 30, color: colors.ink, letterSpacing: -0.8, marginTop: 8 }}>
                {money(shownTotal)}
              </Text>
              <Text style={{ fontFamily: fonts.ui, fontSize: 13, color: colors.faint, marginTop: 4 }}>
                {shownCount
                  ? <>{plural(shownCount, 'sale')}{seeProfit && !picked
                    ? <> · profit <Text style={{ fontFamily: fonts.uiBold, color: d.gross >= 0 ? GP.green : colors.danger }}>{money(d.gross)}</Text></>
                    : see('dashboard.view_avg_price') ? ' · ' + money(average) + ' average' : ''}</>
                  : picked ? 'No sales then' : 'No sales yet'}
              </Text>
              {d.prevTotal && !picked ? (
                <View style={{ alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 9, paddingVertical: 4, paddingHorizontal: 9, borderRadius: 999, backgroundColor: d.delta >= 0 ? colors.goodSoft : colors.dangerSoft }}>
                  <Text style={{ fontFamily: fonts.uiBold, fontSize: 12, color: d.delta >= 0 ? colors.good : colors.danger }}>{d.delta >= 0 ? '▲' : '▼'} {Math.abs(d.delta)}% {PERIOD_WORDS[period].vs}</Text>
                </View>
              ) : null}
              <View style={{ height: 1, backgroundColor: colors.line, marginTop: 14, marginBottom: 12 }} />
              <SlotBars days={d.days} selected={dayPick} onSelect={(i) => setDayPick(i === dayPick ? null : i)} />
              {picked ? (
                <Pressable onPress={() => setDayPick(null)} style={{ alignSelf: 'center', marginTop: 8, minHeight: 36, justifyContent: 'center', paddingHorizontal: 14, borderRadius: 999, backgroundColor: colors.accentSoft }}>
                  <Text style={{ fontFamily: fonts.uiSemi, fontSize: 12.5, color: GP.blue }}>Back to {PERIODS.find((p) => p.v === period)!.l.toLowerCase()}</Text>
                </Pressable>
              ) : null}
            </Card>
          </View>
        ) : null}

        {/* the four actions */}
        {actions.length ? (
          <View style={{ flexDirection: 'row', gap: 8, paddingHorizontal: 16, paddingTop: 12 }}>
            {actions.map((a, i) => {
              const solid = i === 0;
              return (
                <Pressable key={a.l} onPress={() => go(a.r, a.p)} accessibilityRole="button" accessibilityLabel={a.l}
                  style={({ pressed }) => ({
                    flex: 1, alignItems: 'center', gap: 7, paddingVertical: 12, borderRadius: 8, minHeight: 76,
                    backgroundColor: solid ? GP.orange : colors.surface, borderWidth: solid ? 0 : 1, borderColor: colors.line, opacity: pressed ? 0.85 : 1,
                  })}>
                  <View style={{ width: 34, height: 34, borderRadius: 8, backgroundColor: solid ? 'rgba(255,255,255,0.2)' : a.bg, alignItems: 'center', justifyContent: 'center' }}>
                    <Icon name={a.i} size={18} color={solid ? '#fff' : a.fg} />
                  </View>
                  <Text numberOfLines={1} style={{ fontFamily: fonts.uiBold, fontSize: 12, color: solid ? '#fff' : colors.ink }}>{a.l}</Text>
                </Pressable>
              );
            })}
          </View>
        ) : null}

        {/* needs you */}
        {needs.length || dueList.length ? (
          <View style={{ paddingHorizontal: 16, paddingTop: 20 }}>
            <SectionHead title="Needs you" action={needs.length > TODO_SHOWN || needs.length + dueList.length > TODO_SHOWN + REMIND_SHOWN ? 'See all ›' : undefined} onAction={() => go('Notifications')} />
            {needs.length ? (
              <Card style={{ marginBottom: dueList.length ? 10 : 0 }}>
                {needs.slice(0, TODO_SHOWN).map((x, i, a) => (
                  <Pressable key={x.t} onPress={() => go(x.route, x.params)} accessibilityRole="button"
                    style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, paddingHorizontal: 14, minHeight: 56, borderBottomWidth: i === a.length - 1 ? 0 : 1, borderBottomColor: colors.line }}>
                    <View style={{ width: 34, height: 34, borderRadius: 8, backgroundColor: x.bg, alignItems: 'center', justifyContent: 'center' }}>
                      <Icon name={x.icon} size={17} color={x.fg} />
                    </View>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text numberOfLines={1} style={{ fontFamily: fonts.uiBold, fontSize: 13.5, color: colors.ink }}>{x.t}</Text>
                      <Text numberOfLines={1} style={{ fontFamily: fonts.ui, fontSize: 12, color: colors.faint, marginTop: 1 }}>{x.sub}</Text>
                    </View>
                    <Icon name="chev" size={14} color={colors.faint} />
                  </Pressable>
                ))}
              </Card>
            ) : null}
            {dueList.length ? (
              <Card>
                <Text style={{ paddingHorizontal: 15, paddingTop: 12, fontFamily: fonts.uiBold, fontSize: 11.5, letterSpacing: 0.6, color: colors.faint, textTransform: 'uppercase' }}>
                  Payment reminders
                </Text>
                {dueList.slice(0, REMIND_SHOWN).map((r, i, a) => (
                  <ReminderRow key={r.partyId} r={r} last={i === a.length - 1}
                    onOpen={() => go('PartyDetail', { partyId: r.partyId })} onRemind={() => setRemind(r.partyId)} />
                ))}
              </Card>
            ) : null}
          </View>
        ) : null}

        {/* where the money is */}
        {see('dashboard.view_total_amount') ? (<>
          <View style={{ flexDirection: 'row', gap: 10, paddingHorizontal: 16, paddingTop: 20 }}>
            <MoneyTile label="In the drawer" value={money(d.cash)} tone="good" onPress={() => go('Shift')} />
            <MoneyTile label="Bank & mobile" value={money(d.banked)} tone="good" onPress={() => go('Money')} />
          </View>
          <View style={{ flexDirection: 'row', gap: 10, paddingHorizontal: 16, paddingTop: 10 }}>
            <MoneyTile label="Owed to you" value={money(d.owed)} tone="warn"
              // the overdue share earns a line only when there is one
              warn={d.overdue ? money(d.overdue) + ' late' : undefined}
              note={d.owedBy ? plural(d.owedBy, 'customer') : undefined}
              onPress={() => go('Parties')} />
            <MoneyTile label="You owe" value={money(d.owing)} tone="warn" note={d.owingTo ? plural(d.owingTo, 'supplier') : undefined} onPress={() => go('Parties')} />
          </View>
        </>) : null}

        {/* did the period pay */}
        {seeProfit ? (
          <View style={{ paddingHorizontal: 16, paddingTop: 20 }}>
            <SectionHead title={'Profit · ' + PERIODS.find((p) => p.v === period)!.l} action="Profit & loss ›" onAction={() => go('ReportDetail', { id: 'pnl' })} />
            <Card style={{ paddingHorizontal: 15, paddingVertical: 14, gap: 11 }}>
              {profitRows.map((x) => (
                <View key={x.l}>
                  <View style={{ flexDirection: 'row', alignItems: 'baseline', marginBottom: 5 }}>
                    <Text style={{ flex: 1, fontFamily: x.bold ? fonts.uiBold : fonts.ui, fontSize: 13, color: x.bold ? colors.ink : colors.faint }}>{x.l}</Text>
                    <Text numberOfLines={1} style={{ fontFamily: x.bold ? fonts.uiExtra : fonts.uiSemi, fontSize: x.bold ? 14.5 : 13, color: x.bold ? (x.v >= 0 ? GP.green : colors.danger) : colors.ink }}>
                      {x.minus ? '(' + money(x.v) + ')' : money(x.v)}
                    </Text>
                  </View>
                  <View style={{ height: x.bold ? 8 : 6, borderRadius: 4, backgroundColor: colors.sunk, overflow: 'hidden' }}>
                    <View style={{ width: `${Math.min(100, (Math.abs(x.v) / profitMax) * 100)}%`, height: '100%', borderRadius: 4, backgroundColor: x.v < 0 && !x.minus ? colors.danger : x.c }} />
                  </View>
                </View>
              ))}
              {d.revenue ? (
                <Text style={{ fontFamily: fonts.ui, fontSize: 12, color: colors.faint }}>{Math.round((d.gross / d.revenue) * 100)}% gross margin</Text>
              ) : null}
            </Card>
          </View>
        ) : null}

        {/* best sellers */}
        {see('dashboard.view_sales_types') || see('dashboard.view_inventory_value') ? (
          <View style={{ paddingHorizontal: 16, paddingTop: 20 }}>
            <SectionHead title="Best sellers" right={(
              <View style={{ flexDirection: 'row', gap: 6, marginLeft: 'auto' }}>
                {d.lowCount ? <Pressable onPress={() => go('ItemsTab')} style={{ paddingVertical: 4, paddingHorizontal: 9, borderRadius: 999, backgroundColor: colors.warnSoft }}><Text style={{ fontFamily: fonts.uiBold, fontSize: 11.5, color: colors.warn }}>{d.lowCount} low</Text></Pressable> : null}
                {d.outOf ? <Pressable onPress={() => go('ItemsTab')} style={{ paddingVertical: 4, paddingHorizontal: 9, borderRadius: 999, backgroundColor: colors.dangerSoft }}><Text style={{ fontFamily: fonts.uiBold, fontSize: 11.5, color: colors.danger }}>{d.outOf} out</Text></Pressable> : null}
              </View>
            )} />
            <Card style={{ paddingHorizontal: 14, paddingVertical: 12, gap: 12 }}>
              {see('dashboard.view_sales_types') ? (d.top.length ? d.top.map((t, i) => (
                <Pressable key={i + ':' + t.name} onPress={() => go('ReportDetail', { id: 'item-sales' })} style={{ gap: 6 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 8 }}>
                    <Text numberOfLines={1} style={{ flex: 1, fontFamily: fonts.uiSemi, fontSize: 13.5, color: colors.ink }}>{t.name}</Text>
                    <Text style={{ fontFamily: fonts.ui, fontSize: 12, color: colors.faint }}>{t.qty} sold</Text>
                    <Text style={{ fontFamily: fonts.uiBold, fontSize: 13, color: colors.ink, minWidth: 70, textAlign: 'right' }}>{money(t.value)}</Text>
                  </View>
                  <View style={{ height: 5, borderRadius: 3, backgroundColor: colors.sunk, overflow: 'hidden' }}>
                    <View style={{ width: `${Math.max(4, (t.value / topMax) * 100)}%`, height: '100%', backgroundColor: GP.navy, borderRadius: 3 }} />
                  </View>
                </Pressable>
              )) : (
                <Text style={{ fontFamily: fonts.ui, fontSize: 12.5, color: colors.faint }}>Nothing sold in this period yet.</Text>
              )) : null}
              {see('dashboard.view_inventory_value') ? (
                <Pressable onPress={() => go('ItemsTab')} style={{ borderTopWidth: see('dashboard.view_sales_types') ? 1 : 0, borderTopColor: colors.line, paddingTop: see('dashboard.view_sales_types') ? 10 : 0 }}>
                  <Text style={{ fontFamily: fonts.ui, fontSize: 12, color: colors.faint }}>
                    Stock at cost <Text style={{ fontFamily: fonts.uiBold, color: colors.ink }}>{money(d.stockValue)}</Text> · {plural(d.stockedCount, 'item')}{!d.lowCount && !d.outOf && d.stockedCount ? ' · all stocked' : ''}
                  </Text>
                </Pressable>
              ) : null}
            </Card>
          </View>
        ) : null}

        {/* the latest sales */}
        {can('sales') ? (
          <View style={{ paddingHorizontal: 16, paddingTop: 20 }}>
            <SectionHead title="Latest sales" action="See all ›" onAction={() => go('Sales')} />
            <Card>
              {d.recent.length ? d.recent.map((s, i, a) => {
                const who = (s.partyId ? party(s.partyId)?.name : 'Walk-in') || 'Walk-in';
                const credit = s.due > 0;
                return (
                  <Pressable key={s.id} onPress={() => go('SaleDetail', { saleId: s.id })} accessibilityRole="button"
                    style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, paddingHorizontal: 14, minHeight: 60, borderBottomWidth: i === a.length - 1 ? 0 : 1, borderBottomColor: colors.line }}>
                    <View style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: colors.accentSoft, alignItems: 'center', justifyContent: 'center' }}>
                      <Text style={{ fontFamily: fonts.uiBold, fontSize: 12.5, color: colors.ink }}>{initialsOf(who)}</Text>
                    </View>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text numberOfLines={1} style={{ fontFamily: fonts.uiSemi, fontSize: 14, color: colors.ink }}>{who}</Text>
                      <Text numberOfLines={1} style={{ fontFamily: fonts.ui, fontSize: 12, color: colors.faint, marginTop: 2 }}>
                        {s.no} · {new Date(s.ts).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}
                      </Text>
                    </View>
                    <View style={{ alignItems: 'flex-end', gap: 4 }}>
                      <Text style={{ fontFamily: fonts.uiBold, fontSize: 14, color: colors.ink }}>{money(s.total)}</Text>
                      <View style={{ paddingVertical: 2, paddingHorizontal: 7, borderRadius: 4, backgroundColor: credit ? colors.warnSoft : colors.goodSoft }}>
                        <Text style={{ fontFamily: fonts.uiBold, fontSize: 10.5, color: credit ? colors.warn : colors.good }}>{credit ? 'On credit' : 'Paid'}</Text>
                      </View>
                    </View>
                  </Pressable>
                );
              }) : (
                <View style={{ alignItems: 'center', padding: 22, gap: 4 }}>
                  <Icon name="doc" size={22} color={colors.faint} />
                  <Text style={{ fontFamily: fonts.uiBold, fontSize: 14, color: colors.ink }}>No sales yet</Text>
                  <Text style={{ fontFamily: fonts.ui, fontSize: 12.5, color: colors.faint }}>Tap Quick add to ring one up.</Text>
                </View>
              )}
            </Card>
          </View>
        ) : null}
      </ScrollView>

      {/* everything that can be added, from the one place people look for it */}
      <FAB label="Quick add" icon="plus" color={GP.orange} hidden={fab.hidden} onPress={() => setQuick(true)} />
      <QuickSheet visible={quick} onClose={() => setQuick(false)} />
      {remind ? <RemindSheet target={dueList.find((x) => x.partyId === remind) || null} onClose={() => setRemind(null)} /> : null}
    </View>
  );
}
