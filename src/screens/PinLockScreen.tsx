/**
 * WHO IS AT THE TILL.
 *
 * The order is business, then person, then PIN. It used to open straight onto
 * the first profile's keypad, so a cashier had to notice "Not you?" before
 * doing anything, and nothing on the screen said which shop's books these were.
 *
 * Two ways this screen used to leave people stuck:
 *  - A new shop's owner had a PIN of 0000 they never chose. Now a profile with
 *    no PIN is asked to choose one here, twice, before it opens.
 *  - An owner who forgot the PIN had nobody to ask. "Forgot PIN?" emails a
 *    code to the owner's account address (see PinResetSheet). Staff are told to
 *    ask the owner, who resets theirs under Staff & roles.
 */
import React, { useEffect, useRef, useState } from 'react';
import { View, Text, Alert, Animated as RNAnimated } from 'react-native';
import ScrollView from '../components/KeyScroll';
import { Pressable } from '../components/Press';
import { Tap } from '../components/Tap';
import { Logo } from '../components/Logo';
import { useTheme, fonts } from '../theme';
import { useAppData } from '../data/AppDataContext';
import { useAuth } from '../data/AuthContext';
import { Avatar, Panel, ListRow, SectionLabel } from '../components/ui';
import { Icon } from '../components/icons';
import { PinResetSheet } from '../components/PinResetSheet';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { roleName } from '../data/perms';
import { verifyPin } from '../data/pinHash';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { GP, DotGrid, BigCircle, BrandRow, LockDots, GpKeypad, LockedPill, useClock } from '../components/GpBrand';
import type { RootStackParamList } from '../nav/types';

type Props = NativeStackScreenProps<RootStackParamList, 'PinLock'>;

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Four dots that pop as they fill, and shake together on a wrong PIN. */
function PinDots({ filled, error }: { filled: number; error: boolean }) {
  const { colors } = useTheme();
  const shake = useRef(new RNAnimated.Value(0)).current;
  const pops = useRef([0, 1, 2, 3].map(() => new RNAnimated.Value(1))).current;
  const last = useRef(0);
  useEffect(() => {
    if (filled > last.current && filled <= 4) {
      const v = pops[filled - 1];
      v.setValue(0.4);
      RNAnimated.spring(v, { toValue: 1, damping: 8, stiffness: 320, mass: 0.6, useNativeDriver: true }).start();
    }
    last.current = filled;
  }, [filled, pops]);
  useEffect(() => {
    if (!error) return;
    shake.setValue(0);
    RNAnimated.sequence([12, -12, 8, -8, 4, 0].map((x) =>
      RNAnimated.timing(shake, { toValue: x, duration: 45, useNativeDriver: true }))).start();
  }, [error, shake]);
  return (
    <RNAnimated.View style={{ flexDirection: 'row', justifyContent: 'center', gap: 18, paddingTop: 26, paddingBottom: 12, transform: [{ translateX: shake }] }}>
      {[0, 1, 2, 3].map((i) => {
        const on = i < filled;
        return (
          <RNAnimated.View key={i} style={{
            width: 16, height: 16, borderRadius: 8, borderWidth: 2,
            borderColor: error ? colors.danger : on ? colors.accent : colors.lineHard,
            backgroundColor: error ? colors.danger : on ? colors.accent : 'transparent',
            transform: [{ scale: pops[i] }],
          }} />
        );
      })}
    </RNAnimated.View>
  );
}

/** A round key that presses in and springs back, with a light tick. */
function PinKey({ k, onPress }: { k: string; onPress: () => void }) {
  const { colors } = useTheme();
  if (!k) return <View style={{ width: 74, height: 74 }} />;
  const del = k === 'del';
  return (
    <Tap
      feel="spring"
      scaleTo={0.88}
      onPress={onPress}
      accessibilityLabel={del ? 'Delete' : k}
      style={({ pressed }) => ({
        width: 74, height: 74, borderRadius: 37, alignItems: 'center', justifyContent: 'center',
        backgroundColor: del ? 'transparent' : pressed ? colors.accent : colors.surface,
        borderWidth: del ? 0 : 1, borderColor: colors.line,
        ...(del ? null : { shadowColor: '#0B1D2A', shadowOpacity: 0.05, shadowRadius: 10, shadowOffset: { width: 0, height: 3 }, elevation: 1 }),
      })}
    >
      {({ pressed }) => del
        ? <Icon name="back" size={24} color={pressed ? colors.accent : colors.faint} />
        : <Text style={{ fontFamily: fonts.uiBold, fontSize: 27, color: pressed ? colors.accentInk : colors.ink }}>{k}</Text>}
    </Tap>
  );
}

/**
 * The Lock: navy on top (logo, Locked, the clock, this shop, the prompt, the
 * dots and a status line) and the keypad on a white sheet at the bottom.
 */
function LockLayout({ shop, switchable, onSwitch, branchRow, title, sub, pin, err, status, onKey, keypad = true, links }: {
  shop: string; switchable: boolean; onSwitch: () => void; branchRow: React.ReactNode;
  title: string; sub: string; pin: string; err: string; status?: string;
  onKey: (k: string) => void; keypad?: boolean; links: { label: string; onPress: () => void }[];
}) {
  const insets = useSafeAreaInsets();
  const clock = useClock();
  return (
    <View style={{ flex: 1, backgroundColor: GP.navy }}>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ flexGrow: 1 }} bounces={false}>
        <View style={{ flex: 1, paddingTop: insets.top + 16, paddingHorizontal: 20, paddingBottom: 30, overflow: 'hidden' }}>
          <DotGrid />
          <BigCircle size={300} style={{ top: -130, right: -120 }} />
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
            <BrandRow size={30} />
            <LockedPill />
          </View>
          <View style={{ alignItems: 'center', marginTop: 18 }}>
            <Text style={{ fontFamily: fonts.uiExtra, fontSize: 52, lineHeight: 58, color: '#fff', letterSpacing: -1.5 }}>{clock.time}</Text>
            <Text style={{ fontFamily: fonts.ui, fontSize: 13.5, color: 'rgba(255,255,255,0.7)' }}>{clock.date}</Text>
          </View>
          <View style={{ alignItems: 'center', marginTop: 18 }}>
            <Text style={{ fontFamily: fonts.uiSemi, fontSize: 12.5, color: 'rgba(255,255,255,0.65)' }}>This shop</Text>
            <Text numberOfLines={1} style={{ fontFamily: fonts.uiExtra, fontSize: 22, color: '#fff', textTransform: 'uppercase', letterSpacing: 0.4, marginTop: 3 }}>{shop}</Text>
            {switchable ? (
              <Pressable hitSlop={8} onPress={onSwitch} accessibilityRole="link" style={{ minHeight: 32, justifyContent: 'center' }}>
                <Text style={{ fontFamily: fonts.uiBold, fontSize: 12.5, color: '#9cc3ff' }}>Switch business</Text>
              </Pressable>
            ) : null}
          </View>
          {branchRow}
          <View style={{ alignItems: 'center', marginTop: 14 }}>
            <Text style={{ fontFamily: fonts.uiBold, fontSize: 17, color: '#fff' }}>{title}</Text>
            <Text style={{ fontFamily: fonts.ui, fontSize: 12.5, color: 'rgba(255,255,255,0.68)', marginTop: 4, textAlign: 'center', paddingHorizontal: 20 }}>{sub}</Text>
          </View>
          {keypad ? <View style={{ marginTop: 18 }}><LockDots filled={pin.length} error={!!err} /></View> : null}
          <Text accessibilityLiveRegion="polite" style={{ textAlign: 'center', fontFamily: fonts.uiSemi, fontSize: 12.5, color: err ? '#ffb4ab' : 'rgba(255,255,255,0.7)', minHeight: 18, marginTop: 10 }}>{err || status || ''}</Text>
        </View>

        <View style={{ backgroundColor: '#fff', borderTopLeftRadius: 16, borderTopRightRadius: 16, paddingHorizontal: 20, paddingTop: 18, paddingBottom: insets.bottom + 12 }}>
          {keypad ? <GpKeypad onKey={onKey} size={58} gap={8} /> : null}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', columnGap: 20, marginTop: keypad ? 8 : 0 }}>
            {links.map((l) => (
              <Pressable key={l.label} onPress={l.onPress} hitSlop={6} accessibilityRole="link" style={{ minHeight: 44, justifyContent: 'center' }}>
                <Text style={{ fontFamily: fonts.uiBold, fontSize: 13, color: GP.blue }}>{l.label}</Text>
              </Pressable>
            ))}
          </View>
        </View>
      </ScrollView>
    </View>
  );
}

export default function PinLockScreen({ navigation }: Props) {
  const { colors } = useTheme();
  const { db, login, updateUser, setWarehouse } = useAppData();
  const { account } = useAuth();
  const users = (db?.users || []).filter((u) => u.active);
  // one profile: nothing to choose. Several: ask, rather than assume the first.
  const [selected, setSelected] = useState(users.length === 1 ? users[0].id : '');
  const [pin, setPin] = useState('');
  const [first, setFirst] = useState(''); // when choosing a PIN, the first entry
  const [err, setErr] = useState('');
  const [resetOpen, setResetOpen] = useState(false);
  // "Forgot PIN?" with nobody chosen yet: only then are the names shown
  const [picking, setPicking] = useState(false);

  const user = users.find((u) => u.id === selected);
  const choosing = !!user && !user.pin;
  const ownerEmail = db?.ownerEmail || account?.email || '';
  const branches = db?.warehouses || [];
  const here = db?.session.warehouse;

  // never unlock into a branch that has been disabled
  useEffect(() => {
    const cur = branches.find((w) => w.id === here);
    if (cur && cur.active === false) {
      const live = branches.find((w) => w.active !== false);
      if (live) { try { setWarehouse(live.id); } catch { /* nothing live */ } }
    }
  }, [here, branches.length]);

  function fail(msg: string) {
    setErr(msg);
    setTimeout(() => { setErr(''); setPin(''); }, 450);
  }

  function enter(next: string) {
    if (!user) {
      // the PIN says who it is, as on the computer
      const who = users.find((u) => u.pin && verifyPin(next, u.pin));
      if (who && login(who.id, next)) navigation.replace('Main');
      else fail('That PIN is not right.');
      return;
    }
    if (choosing) {
      if (user.role !== 'owner') return;
      if (!first) { setFirst(next); setPin(''); return; }
      if (first !== next) { setFirst(''); return fail('Those did not match. Choose it again.'); }
      updateUser(user.id, { pin: next });
      if (login(user.id, next)) navigation.replace('Main');
      return;
    }
    if (login(user.id, next)) navigation.replace('Main');
    else fail('That PIN is not right.');
  }

  function onKey(k: string) {
    if (k === 'del') { setPin(pin.slice(0, -1)); return; }
    if (k === 'clear') { setPin(''); return; }
    press(k);
  }
  const shopName = db?.firm.name || 'This shop';
  const toSignIn = { label: 'Sign in with account', onPress: () => navigation.navigate('SignIn' as never) };

  function press(d: string) {
    if (pin.length >= 4) return;
    const next = pin + d;
    setPin(next);
    if (next.length === 4) setTimeout(() => enter(next), 80);
  }

  /**
   * Reset by a one-time code. It always goes to the owner's email, never to an
   * address typed here: for the owner that is their own inbox, and for staff it
   * means the owner reads the code out, so a PIN is never reset without them.
   */
  function forgotFor(_id: string) {
    if (!ownerEmail) {
      Alert.alert('Forgot your PIN?', 'This shop has no owner email on record, so a code cannot be sent. The owner can set a new PIN under Settings, Staff & roles.');
      return;
    }
    setResetOpen(true);
  }

  function forgot() {
    if (!user) return;
    if (!ownerEmail) {
      Alert.alert('Forgot your PIN?', 'This shop has no owner email on record, so a code cannot be sent. The owner can set a new PIN under Settings, Staff & roles.');
      return;
    }
    setResetOpen(true);
  }

  function resetDone(newPin: string) {
    if (!user) return;
    updateUser(user.id, { pin: newPin });
    setResetOpen(false);
    if (login(user.id, newPin)) navigation.replace('Main');
  }

  /* the shop these books belong to, so nobody unlocks the wrong one */
  const shopHead = (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, borderRadius: 4, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line }}>
      <View style={{ width: 40, height: 40, borderRadius: 4, backgroundColor: colors.sunk, alignItems: 'center', justifyContent: 'center' }}>
        <Icon name="home" size={20} color={colors.ink} />
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={{ fontFamily: fonts.uiBold, fontSize: 14, color: colors.ink }}>{db?.firm.name || 'This shop'}</Text>
        <Text numberOfLines={1} style={{ fontFamily: fonts.ui, fontSize: 12.5, color: colors.faint, marginTop: 2 }}>
          {account?.email ? account.email : 'On this phone'}
        </Text>
      </View>
      {account ? (
        <Pressable hitSlop={8} onPress={() => navigation.navigate('Businesses' as never)}>
          <Text style={{ fontFamily: fonts.uiBold, fontSize: 12.5, color: colors.accent }}>Switch</Text>
        </Pressable>
      ) : null}
    </View>
  );

  const branchRow = branches.length > 1 ? (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 8, marginTop: 10 }}>
      {branches.map((w) => {
        const off = w.active === false;
        const on = w.id === here && !off;
        return (
          <Pressable
            key={w.id}
            disabled={off}
            onPress={() => { try { setWarehouse(w.id); } catch { /* refused */ } }}
            android_ripple={{ color: colors.accentSoft }}
            style={({ pressed }) => ({
              paddingVertical: 8, paddingHorizontal: 13, borderRadius: 999, borderWidth: 1,
              borderColor: on ? '#fff' : 'rgba(255,255,255,0.3)',
              backgroundColor: on ? 'rgba(255,255,255,0.16)' : 'transparent',
              opacity: off ? 0.6 : pressed ? 0.72 : 1,
              transform: [{ scale: pressed && !off ? 0.96 : 1 }],
            })}
          >
            <Text style={{ fontFamily: fonts.uiSemi, fontSize: 12.5, color: off ? 'rgba(255,255,255,0.45)' : on ? '#fff' : 'rgba(255,255,255,0.75)', textDecorationLine: off ? 'line-through' : 'none' }}>
              {w.name}{off ? ' · disabled' : ''}
            </Text>
          </Pressable>
        );
      })}
    </View>
  ) : null;

  const ownerNoPin = users.find((u) => u.role === 'owner' && !u.pin);
  if (!user && !picking) {
    return (
      <LockLayout
        shop={shopName} switchable={!!account} onSwitch={() => navigation.navigate('Businesses' as never)} branchRow={branchRow}
        title="Enter your PIN" sub="Your PIN opens your own profile."
        pin={pin} err={err} onKey={onKey}
        links={[
          ...(ownerNoPin ? [{ label: 'Owner: choose your PIN', onPress: () => { setSelected(ownerNoPin.id); setPin(''); setFirst(''); } }] : []),
          { label: 'Forgot PIN? Reset with an email code', onPress: () => { setPicking(true); setPin(''); setErr(''); } },
          toSignIn,
        ]}
      />
    );
  }

  if (!user) {
    return (
      <ScrollView style={{ flex: 1, backgroundColor: colors.bg }} contentContainerStyle={{ padding: 16, paddingTop: 52 }}>
        {shopHead}
        {branchRow}
        <View style={{ alignItems: 'center', paddingVertical: 26 }}>
          <Logo size={64} />
          <Text style={{ fontFamily: fonts.uiExtra, fontSize: 18, color: colors.ink, marginTop: 16 }}>Whose PIN?</Text>
          <Text style={{ fontFamily: fonts.ui, fontSize: 12.5, color: colors.faint, marginTop: 6 }}>Pick the profile to reset. The code goes to the owner.</Text>
        </View>
        <SectionLabel>Profiles</SectionLabel>
        <Panel flush>
          {users.map((u, i, arr) => (
            <ListRow
              key={u.id}
              icon={u.role === 'owner' ? 'owner' : 'user'}
              title={u.name}
              subtitle={roleName(db, u.role) + (u.pin ? '' : ' · no PIN yet')}
              onPress={() => { setSelected(u.id); setPin(''); setFirst(''); setErr(''); setPicking(false); if (u.pin) forgotFor(u.id); }}
              last={i === arr.length - 1}
            />
          ))}
        </Panel>
      </ScrollView>
    );
  }

  const staffWithoutPin = choosing && user.role !== 'owner';
  const prompt = staffWithoutPin
    ? 'No PIN has been set for this profile. Ask the owner to set one under Staff & roles.'
    : choosing
      ? (first ? 'Type the same PIN again' : 'Choose a four-digit PIN')
      : 'Enter your PIN';

  return (
    <>
      <LockLayout
        shop={shopName} switchable={!!account} onSwitch={() => navigation.navigate('Businesses' as never)} branchRow={branchRow}
        title={user.name} sub={cap(user.role) + ' · ' + prompt}
        pin={pin} err={err} onKey={onKey} keypad={!staffWithoutPin}
        links={[
          ...(staffWithoutPin ? [{ label: 'Reset it with an email code', onPress: forgot }] : []),
          ...(!choosing ? [{ label: 'Forgot PIN? Reset with an email code', onPress: forgot }] : []),
          ...(users.length > 1 ? [{ label: 'Back to the PIN pad', onPress: () => { setSelected(''); setPin(''); setFirst(''); setPicking(false); } }] : []),
          toSignIn,
        ]}
      />
      <PinResetSheet visible={resetOpen} email={ownerEmail} onClose={() => setResetOpen(false)} onDone={resetDone} />
    </>
  );
}
