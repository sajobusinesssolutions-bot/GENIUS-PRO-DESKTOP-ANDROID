/**
 * quickBlock() — reference line 5506 — and SHEETS.quickAll — reference line 6223.
 * The dashboard shows a 5-column `.qgrid` of `.qbtn` tiles that expand inline into
 * a 2-column `.g2` of `.tile.qact` actions; the centre FAB opens the same catalogue
 * as a bottom sheet titled "What are you doing?".
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, Animated, ScrollView, Pressable as RNPressable, Modal, TextInput, KeyboardAvoidingView, Platform } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { plural } from '../data/helpers';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Pressable } from './Press';
import { useTheme, fonts } from '../theme';
import { useAppData } from '../data/AppDataContext';
import { canFor } from '../data/perms';
import { permFor } from '../nav/routePerms';
import { QuickGroup, QuickTone, quickFor, COMMON_FOR } from '../data/quick';
import { editionOf } from '../data/editions';
import { Grid, Tile, Cap, Chip, Search, ListRow, EmptyBlock } from './ui';
import { Icon } from './icons';
import { Sheet } from './Sheet';
import { useGo } from '../nav/navigate';

export function useToneColor() {
  const { colors } = useTheme();
  // black icons on a quiet tile, whatever the group
  return (_t: QuickTone | 'soft'): [string, string] => [colors.ink, colors.sunk];
}

function useVisibleQuick(): QuickGroup[] {
  const { db } = useAppData();
  const role = db?.session.role;
  /* Each tile shows when its own screen would open for this person: the
     tile's permission where it names one, else the screen's (nav/routePerms) —
     so a cashier given Open and Close shift sees those two, even in a group
     whose other tiles stay closed to them. A group shows when any tile does. */
  return quickFor(editionOf(db)).map((g) => ({
    ...g,
    items: g.items.filter((it) => {
      if (it.perm) return canFor(role, it.perm);
      const screen = permFor(it.route, it.params);
      return screen ? canFor(role, screen) : canFor(role, g.perm);
    }),
  })).filter((g) => g.items.length > 0);
}

function ActionTiles({ group, onPick }: { group: QuickGroup; onPick: (route: string, params?: any) => void }) {
  const tone = useToneColor();
  const [fg] = tone(group.tone);
  return (
    <Grid cols={2}>
      {group.items.map((it) => (
        <Tile key={it.n} icon={it.i} iconColor={fg} name={it.n} horizontal onPress={() => onPick(it.route, it.params)} />
      ))}
    </Grid>
  );
}

/** The dashboard block. */
export function QuickBlock() {
  const { colors } = useTheme();
  const go = useGo();
  const groups = useVisibleQuick();
  const [open, setOpen] = useState<string>('');
  const tone = useToneColor();

  return (
    <View style={{ paddingHorizontal: 16, paddingTop: 6, paddingBottom: 2 }}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 9 }}>
        <Cap>Quick actions</Cap>
        <Chip label={open === '__all' ? 'Close' : 'Show all'} onPress={() => setOpen(open === '__all' ? '' : '__all')} />
      </View>

      <Grid cols={5} gap={7}>
        {groups.map((g) => {
          const on = open === g.g || open === '__all';
          const [fg, bg] = tone(g.tone);
          return (
            <Pressable
              key={g.g}
              onPress={() => setOpen(on && open !== '__all' ? '' : g.g)}
              style={{
                backgroundColor: on ? colors.accentSoft : colors.surface,
                borderWidth: 1, borderColor: on ? colors.accent : colors.line, borderRadius: 4,
                paddingTop: 9, paddingBottom: 8, paddingHorizontal: 4, alignItems: 'center', gap: 5,
              }}
            >
              <View style={{ width: 30, height: 30, borderRadius: 4, backgroundColor: bg, alignItems: 'center', justifyContent: 'center' }}>
                <Icon name={g.i} size={17} color={fg} />
              </View>
              <Text numberOfLines={1} style={{ fontFamily: fonts.uiSemi, fontSize: 12.5, color: on ? colors.accent : colors.soft }}>{g.g}</Text>
            </Pressable>
          );
        })}
      </Grid>

      {groups.filter((g) => open === g.g || open === '__all').map((g) => (
        <View key={g.g}>
          <Cap style={{ marginTop: 12, marginBottom: 8 }}>{g.g}</Cap>
          <ActionTiles group={g} onPick={go} />
        </View>
      ))}
    </View>
  );
}

/** A tile that gives under the finger and springs back. */
function Pop({ onPress, style, children, label }: { onPress: () => void; style: any; children: React.ReactNode; label: string }) {
  const s = useRef(new Animated.Value(1)).current;
  const to = (v: number) => Animated.spring(s, { toValue: v, useNativeDriver: true, speed: 40, bounciness: v === 1 ? 10 : 0 }).start();
  return (
    <RNPressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} onPressIn={() => to(0.94)} onPressOut={() => to(1)} style={{ width: style?.width }}>
      <Animated.View style={[style, { width: '100%', transform: [{ scale: s }] }]}>{children}</Animated.View>
    </RNPressable>
  );
}

/**
 * The Quick add sheet — the one list most people reach for — rising over navy.
 *
 * "Most used" is the four this person picked most this month (counted on this
 * phone), topped up with what the trade does all day until there is a month's
 * use to go on. Under it every group, each in its own colour as a 4-column
 * grid. Typing in the search narrows every group as it goes.
 */
/** The section headings, in the words of what is done there. */
const SECTION: Record<string, string> = {
  Sell: 'Sale transactions', Money: 'Money', Stock: 'Stock & purchases', People: 'Customers & people', Day: 'Day & reports',
  Orders: 'Orders', Menu: 'Menu & kitchen', Counter: 'Counter', Drugs: 'Drugs & stock',
};
/** The short word in the corner of a Most used card. */
const SHORT: Record<string, string> = {
  Sell: 'Sales', Money: 'Money', Stock: 'Stock', People: 'People', Day: 'Day', Orders: 'Orders', Menu: 'Menu', Counter: 'Sales', Drugs: 'Stock',
};
/** One line under each Most used title. */
const ABOUT: Record<string, string> = {
  'New sale': 'Ring up a customer', 'Money received': 'A customer pays you', 'Record expense': 'Rent, transport, airtime',
  'Add product': 'Name, price and stock', 'New purchase': 'Stock in from a supplier', 'Add customer': 'Name and phone',
  'New order': 'A table or a takeaway', 'Open tickets': 'Orders not yet paid', 'Add dish': 'Name, price and recipe',
  'Day close': 'Count the drawer and close', 'Buy ingredients': 'Stock in for the kitchen', 'Add drug': 'Name, price and batches',
  'Receive drugs': 'Stock in from a distributor', 'Expiring soon': 'Batches near their date', 'Money paid out': 'You pay someone',
  'Record income': 'Money in that is not a sale', 'Quotation': 'A price before the sale',
};

/* Each group keeps one colour through the sheet: its square, its icons, its tiles. */
const HUE: Record<QuickTone, string> = {
  accent: '#1a73e8', good: '#16976a', warnc: '#e8710a', rail: '#7c3aed', danger: '#db2777',
};
const soft = (hex: string, a = '1F') => hex + a;

/** How often each action was picked, this month, on this phone. */
const USAGE_KEY = 'quick.usage';
type Usage = { month: string; counts: Record<string, number> };
const thisMonth = () => new Date().toISOString().slice(0, 7);
let usageMem: Usage = { month: thisMonth(), counts: {} };

const NAVY = '#0e2a52';
const INK = '#0f1f3a';
const MUT = '#5f6b7d';
const LINE = '#dde2ea';

export function QuickSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const go = useGo();
  const insets = useSafeAreaInsets();
  const groups = useVisibleQuick();
  const [q, setQ] = useState('');
  const [usage, setUsage] = useState<Usage>(usageMem);

  useEffect(() => {
    if (!visible) return;
    AsyncStorage.getItem(USAGE_KEY).then((v) => {
      try {
        const u = JSON.parse(v || 'null') as Usage | null;
        const fresh = u && u.month === thisMonth() ? u : { month: thisMonth(), counts: {} };
        usageMem = fresh; setUsage(fresh);
      } catch { /* none kept */ }
    }).catch(() => {});
  }, [visible]);

  // the sheet rises with its tiles following a moment behind
  const rise = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!visible) { rise.setValue(0); return; }
    Animated.timing(rise, { toValue: 1, duration: 260, delay: 60, useNativeDriver: true }).start();
  }, [visible, rise]);

  const close = () => { setQ(''); onClose(); };
  const pick = (name: string, route: string, params?: Record<string, unknown>) => {
    const base = usage.month === thisMonth() ? usage : { month: thisMonth(), counts: {} };
    const next = { month: base.month, counts: { ...base.counts, [name]: (base.counts[name] || 0) + 1 } };
    usageMem = next; setUsage(next);
    AsyncStorage.setItem(USAGE_KEY, JSON.stringify(next)).catch(() => {});
    close();
    setTimeout(() => go(route, params), 120);
  };

  /** Everything, flattened. */
  const all = useMemo(() => groups.flatMap((g) => g.items.map((it) => ({ g, it }))), [groups]);

  const { db } = useAppData();
  const COMMON = COMMON_FOR[editionOf(db)];
  const used = Object.entries(usage.counts).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]).map(([n]) => n);
  const mine = used.length > 0;
  const most = useMemo(() => {
    const names = [...used, ...COMMON.filter((n) => !used.includes(n))];
    return names.map((n) => all.find((x) => x.it.n === n)).filter(Boolean).slice(0, 4) as typeof all;
  }, [all, COMMON, usage]);   // eslint-disable-line react-hooks/exhaustive-deps

  const needle = q.trim().toLowerCase();
  const shown = groups.map((g) => ({
    g,
    items: needle ? g.items.filter((it) => (it.n + ' ' + g.g + ' ' + (SECTION[g.g] || '')).toLowerCase().includes(needle)) : g.items,
  })).filter((x) => x.items.length > 0);

  const fade = (i: number) => ({
    opacity: rise,
    transform: [{ translateY: rise.interpolate({ inputRange: [0, 1], outputRange: [10 + i * 4, 0] }) }],
  });

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={close} statusBarTranslucent>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }}>
        <View style={{ flex: 1, backgroundColor: 'rgba(14,42,82,0.92)' }}>
          <RNPressable style={{ flex: 1, minHeight: 60 }} onPress={close} accessibilityLabel="Close Quick add" />
          <View style={{ maxHeight: '92%', backgroundColor: '#fff', borderTopLeftRadius: 18, borderTopRightRadius: 18, paddingTop: 8 }}>
            <View style={{ alignSelf: 'center', width: 40, height: 4, borderRadius: 2, backgroundColor: '#cfd6e0' }} />
            <View style={{ flexDirection: 'row', alignItems: 'flex-start', paddingHorizontal: 18, paddingTop: 12, gap: 12 }}>
              <View style={{ flex: 1 }}>
                <Text style={{ fontFamily: fonts.uiExtra, fontSize: 24, color: NAVY, letterSpacing: -0.5 }}>Quick add</Text>
                <Text style={{ fontFamily: fonts.ui, fontSize: 13, color: MUT, marginTop: 2 }}>What are you recording?</Text>
              </View>
              <RNPressable onPress={close} accessibilityRole="button" accessibilityLabel="Close" hitSlop={4}
                style={({ pressed }) => ({ width: 44, height: 44, borderRadius: 8, backgroundColor: pressed ? '#e2e7ee' : '#eef1f5', alignItems: 'center', justifyContent: 'center' })}>
                <Icon name="x" size={20} color={INK} />
              </RNPressable>
            </View>
            <View style={{ marginHorizontal: 18, marginTop: 14, flexDirection: 'row', alignItems: 'center', gap: 9, height: 46, borderRadius: 6, borderWidth: 1, borderColor: LINE, paddingHorizontal: 12 }}>
              <Icon name="search" size={18} color={MUT} />
              <TextInput value={q} onChangeText={setQ} placeholder="Search: sale, expense, customer…" placeholderTextColor="#98a2b3"
                accessibilityLabel="Search the actions" returnKeyType="search"
                style={{ flex: 1, fontFamily: fonts.ui, fontSize: 14.5, color: INK, paddingVertical: 0, height: '100%' }} />
              {q ? (
                <RNPressable onPress={() => setQ('')} accessibilityLabel="Clear the search" hitSlop={8} style={{ width: 32, height: 32, alignItems: 'center', justifyContent: 'center' }}>
                  <Icon name="x" size={16} color={MUT} />
                </RNPressable>
              ) : null}
            </View>

            <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingHorizontal: 18, paddingBottom: insets.bottom + 24 }}>
              {!needle && most.length ? (
                <View style={{ paddingTop: 18 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', marginBottom: 10 }}>
                    <Text style={{ fontFamily: fonts.uiBold, fontSize: 15, color: INK }}>Most used</Text>
                    <Text style={{ fontFamily: fonts.ui, fontSize: 12, color: MUT }}>{mine ? 'By you, this month' : 'To start with'}</Text>
                  </View>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: 10 }}>
                    {most.map(({ g, it }, i) => {
                      const hue = HUE[g.tone];
                      const lead = i === 0 && (it.n === 'New sale' || it.n === 'New order');
                      return (
                        <Animated.View key={it.n} style={[{ width: '48.5%' }, fade(i)]}>
                          <Pop label={it.n} onPress={() => pick(it.n, it.route, it.params)} style={{
                            padding: 12, borderRadius: 8, borderWidth: 1, borderColor: LINE, backgroundColor: '#fff', minHeight: 104,
                          }}>
                            <View style={{ flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between' }}>
                              <View style={{ width: 38, height: 38, borderRadius: 8, backgroundColor: lead ? '#ff6a13' : soft(hue), alignItems: 'center', justifyContent: 'center' }}>
                                <Icon name={it.i} size={20} color={lead ? '#fff' : hue} />
                              </View>
                              <Text style={{ fontFamily: fonts.uiSemi, fontSize: 10.5, color: MUT }}>{SHORT[g.g] || g.g}</Text>
                            </View>
                            <Text numberOfLines={1} style={{ fontFamily: fonts.uiBold, fontSize: 14, color: INK, marginTop: 10 }}>{it.n}</Text>
                            <Text numberOfLines={1} style={{ fontFamily: fonts.ui, fontSize: 12, color: MUT, marginTop: 2 }}>{ABOUT[it.n] || SECTION[g.g] || g.g}</Text>
                          </Pop>
                        </Animated.View>
                      );
                    })}
                  </View>
                </View>
              ) : null}

              {!needle ? <Text style={{ fontFamily: fonts.uiBold, fontSize: 15, color: INK, marginTop: 22 }}>Browse by type</Text> : null}

              {shown.length ? shown.map(({ g, items }, gi) => {
                const hue = HUE[g.tone];
                return (
                  <Animated.View key={g.g} style={[{ paddingTop: 16 }, fade(gi + 2)]}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                      <View style={{ width: 12, height: 12, borderRadius: 3, backgroundColor: hue }} />
                      <Text style={{ flex: 1, fontFamily: fonts.uiBold, fontSize: 13.5, color: INK }}>{SECTION[g.g] || g.g}</Text>
                      <Text style={{ fontFamily: fonts.ui, fontSize: 12, color: MUT }}>{plural(items.length, 'action')}</Text>
                    </View>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', rowGap: 6 }}>
                      {items.map((it) => (
                        <Pop key={it.n} label={it.n} onPress={() => pick(it.n, it.route, it.params)} style={{ width: '25%', alignItems: 'center', paddingVertical: 6, paddingHorizontal: 3, minHeight: 88 }}>
                          <View style={{ width: 48, height: 48, borderRadius: 8, backgroundColor: soft(hue), alignItems: 'center', justifyContent: 'center' }}>
                            <Icon name={it.i} size={22} color={hue} />
                          </View>
                          <Text numberOfLines={2} style={{ fontFamily: fonts.uiSemi, fontSize: 11.5, lineHeight: 14, color: INK, textAlign: 'center', marginTop: 6 }}>
                            {it.n}
                          </Text>
                        </Pop>
                      ))}
                    </View>
                  </Animated.View>
                );
              }) : (
                <View style={{ paddingTop: 18 }}>
                  <EmptyBlock icon="dots" title={'Nothing matches "' + q.trim() + '"'} hint="Try the name of the thing itself — a sale, an expense, a customer." />
                </View>
              )}
            </ScrollView>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}
