/**
 * SaljoeHub.tsx — this phone's side of the SALJOE Hub, on screen.
 *
 *   SaljoeSignup     the first-run card: who the business is, and ONE unticked
 *                    consent box, separate from anything else
 *   SaljoeNotices    a small dismissible notice, kept off work screens
 *   SaljoeSettings   Settings → "Messages from SALJOE TECH", a switch per channel
 *   InviteBusiness   the referral code, the reward, and Share
 *
 * Three things these deliberately do NOT do.
 *
 * They never block the till. Every call is fire-and-forget; a hub that is down
 * shows nothing and says nothing, because a shopkeeper can do nothing about our
 * server and should not be made to worry about it.
 *
 * They never cover a work screen. The notice is rendered by the dashboard only.
 * A notice over a sale being rung up costs somebody a sale.
 *
 * They never read the phone's contacts, and there is no "import your customers"
 * anywhere. Sharing an invitation opens the SYSTEM SHARE SHEET and the
 * shopkeeper chooses who to send it to — WhatsApp, SMS, anyone. That choice is
 * theirs, not ours, and the app never learns who they picked.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { View, Text, TextInput, Pressable, Switch, Share, ActivityIndicator } from 'react-native';
import { useTheme, fonts } from '../theme';
import { Panel, SectionLabel } from './kit';
import * as hub from '../data/saljoeHub';

/* ── small pieces, in this app's voice ────────────────────────────────────── */

function Field({ label, value, onChange, placeholder, keyboardType, autoFocus, mono }: {
  label: string; value: string; onChange: (v: string) => void;
  placeholder?: string; keyboardType?: 'default' | 'phone-pad' | 'email-address'; autoFocus?: boolean; mono?: boolean;
}) {
  const { colors } = useTheme();
  return (
    <View style={{ marginBottom: 11 }}>
      <Text style={{ fontFamily: fonts.ui, fontSize: 11.5, color: colors.faint, textTransform: 'uppercase', letterSpacing: 0.4, marginBottom: 4 }}>
        {label}
      </Text>
      <TextInput
        value={value}
        onChangeText={onChange}
        placeholder={placeholder}
        placeholderTextColor={colors.faint}
        keyboardType={keyboardType || 'default'}
        autoFocus={autoFocus}
        autoCapitalize={keyboardType === 'email-address' ? 'none' : 'words'}
        style={{
          fontFamily: mono ? fonts.ui : fonts.ui, fontSize: 15, color: colors.ink,
          borderWidth: 1, borderColor: colors.line, borderRadius: 8,
          paddingHorizontal: 12, paddingVertical: 10, minHeight: 46,
          backgroundColor: colors.surface, letterSpacing: mono ? 2 : 0,
        }}
      />
    </View>
  );
}

function Btn({ title, onPress, primary, disabled }: { title: string; onPress: () => void; primary?: boolean; disabled?: boolean }) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      /* 46 high: a thumb in a market, not a mouse */
      style={({ pressed }) => ({
        minHeight: 46, paddingHorizontal: 18, borderRadius: 8,
        alignItems: 'center', justifyContent: 'center',
        backgroundColor: primary ? colors.accent : colors.surface,
        borderWidth: primary ? 0 : 1, borderColor: colors.line,
        opacity: disabled ? 0.5 : pressed ? 0.85 : 1,
      })}
    >
      <Text style={{ fontFamily: fonts.uiBold, fontSize: 14.5, color: primary ? '#fff' : colors.ink }}>{title}</Text>
    </Pressable>
  );
}

/* ── the first-run card ───────────────────────────────────────────────────── */

const TYPES = ['shop', 'pharmacy', 'hardware', 'hotel', 'restaurant', 'other'];

export function SaljoeSignup({ onDone }: { onDone: (registered: boolean) => void }) {
  const { colors } = useTheme();
  const [f, setF] = useState<hub.SignupForm & { whatsappSame: boolean; consent: boolean }>({
    businessName: '', businessType: 'shop', district: '', contactName: '',
    phone: '', whatsappSame: true, whatsapp: '', email: '', referralCode: '', consent: false,
  });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const set = <K extends keyof typeof f>(k: K) => (v: (typeof f)[K]) => setF((p) => ({ ...p, [k]: v }));

  const save = async () => {
    setErr('');
    if (!String(f.businessName).trim()) return setErr('What is the business called?');
    if (!hub.phoneLooksRight(f.phone)) return setErr('That phone number does not look right. Use 07xx xxx xxx.');
    setBusy(true);
    try {
      await hub.register(f);
    } catch {
      /* It is saved on this phone either way. Being offline must not look like
         failure, because to the shopkeeper it is not. */
    } finally {
      setBusy(false);
      onDone(true);
    }
  };

  const later = async () => { await hub.skip().catch(() => {}); onDone(false); };

  return (
    <Panel style={{ marginBottom: 14 }}>
      <Text style={{ fontFamily: fonts.uiExtra, fontSize: 17, color: colors.ink }}>Keep in touch with SALJOE TECH</Text>
      <Text style={{ fontFamily: fonts.ui, fontSize: 13, lineHeight: 19, color: colors.soft, marginTop: 5, marginBottom: 14 }}>
        So we know who to tell about new features and offers, and so we can credit you if you
        recommend us. Your sales, customers and prices are never sent.
      </Text>

      <Field label="Business name" value={f.businessName} onChange={set('businessName')} autoFocus />
      <View style={{ marginBottom: 11 }}>
        <Text style={{ fontFamily: fonts.ui, fontSize: 11.5, color: colors.faint, textTransform: 'uppercase', letterSpacing: 0.4, marginBottom: 6 }}>
          What kind of business
        </Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 7 }}>
          {TYPES.map((t) => {
            const on = f.businessType === t;
            return (
              <Pressable
                key={t}
                onPress={() => setF((p) => ({ ...p, businessType: t }))}
                style={{
                  minHeight: 38, paddingHorizontal: 13, justifyContent: 'center', borderRadius: 19,
                  backgroundColor: on ? colors.accent : colors.surface,
                  borderWidth: on ? 0 : 1, borderColor: colors.line,
                }}
              >
                <Text style={{ fontFamily: fonts.ui, fontSize: 13.5, color: on ? '#fff' : colors.soft, textTransform: 'capitalize' }}>{t}</Text>
              </Pressable>
            );
          })}
        </View>
      </View>
      <Field label="District" value={f.district || ''} onChange={set('district')} placeholder="e.g. Wakiso" />
      <Field label="Your name" value={f.contactName || ''} onChange={set('contactName')} />
      <Field label="Phone" value={f.phone} onChange={set('phone')} keyboardType="phone-pad" placeholder="07xx xxx xxx" />

      <Pressable
        onPress={() => setF((p) => ({ ...p, whatsappSame: !p.whatsappSame }))}
        style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44 }}
      >
        <Switch value={f.whatsappSame} onValueChange={(v) => setF((p) => ({ ...p, whatsappSame: v }))} />
        <Text style={{ fontFamily: fonts.ui, fontSize: 14, color: colors.ink }}>WhatsApp is the same number</Text>
      </Pressable>
      {!f.whatsappSame ? (
        <Field label="WhatsApp number" value={f.whatsapp || ''} onChange={set('whatsapp')} keyboardType="phone-pad" />
      ) : null}

      <Field label="Email (if you have one)" value={f.email || ''} onChange={set('email')} keyboardType="email-address" />
      <Field label="Referral code (if somebody gave you one)" value={f.referralCode || ''} onChange={set('referralCode')} mono />

      {/* One box, unticked, set apart. Not bundled with the terms, and not
          ticked for them: an agreement nobody actively gave is not one. */}
      <View style={{
        borderWidth: 1, borderColor: colors.line, borderRadius: 8,
        padding: 12, marginTop: 6, marginBottom: 4, backgroundColor: colors.bg,
      }}>
        <Pressable
          onPress={() => setF((p) => ({ ...p, consent: !p.consent }))}
          style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10, minHeight: 44 }}
        >
          <Switch value={f.consent} onValueChange={(v) => setF((p) => ({ ...p, consent: v }))} />
          <Text style={{ flex: 1, fontFamily: fonts.ui, fontSize: 13.5, lineHeight: 19, color: colors.ink }}>
            {hub.CONSENT_TEXT}
          </Text>
        </Pressable>
      </View>

      {err ? <Text style={{ fontFamily: fonts.ui, fontSize: 13, color: colors.danger, marginTop: 8 }}>{err}</Text> : null}

      <View style={{ flexDirection: 'row', gap: 9, marginTop: 14 }}>
        <Btn title={busy ? 'Saving…' : 'Save'} onPress={save} primary disabled={busy} />
        <Btn title="Not now" onPress={later} disabled={busy} />
      </View>
    </Panel>
  );
}

/** Should the card be shown? Asked once; "Not now" is remembered. */
export function useSaljoeSignup(): [boolean, (v: boolean) => void] {
  const [need, setNeed] = useState(false);
  useEffect(() => {
    let dead = false;
    hub.needsRegistration()
      .then((v) => { if (!dead) setNeed(v); })
      .catch(() => {});                              /* silence is correct */
    return () => { dead = true; };
  }, []);
  return [need, setNeed];
}

/* ── the notice ───────────────────────────────────────────────────────────── */

/** Rendered by the dashboard only. One at a time, and gone once closed. */
export function SaljoeNotices() {
  const { colors } = useTheme();
  const [list, setList] = useState<hub.HubNotice[]>([]);
  useEffect(() => {
    let dead = false;
    hub.messages().then((m) => { if (!dead) setList(m); }).catch(() => {});
    return () => { dead = true; };
  }, []);

  if (!list.length) return null;
  const m = list[0];
  const close = () => {
    setList((l) => l.filter((x) => String(x.id) !== String(m.id)));
    hub.dismiss(String(m.id)).catch(() => {});
  };

  return (
    <View style={{
      flexDirection: 'row', alignItems: 'center', gap: 11,
      backgroundColor: colors.surface, borderRadius: 10, padding: 13, marginBottom: 12,
      borderLeftWidth: 3, borderLeftColor: colors.accent,
    }}>
      <View style={{ flex: 1 }}>
        <Text style={{ fontFamily: fonts.uiBold, fontSize: 14, color: colors.ink }}>{m.title}</Text>
        {m.body ? (
          <Text style={{ fontFamily: fonts.ui, fontSize: 13, lineHeight: 18, color: colors.soft, marginTop: 2 }}>{m.body}</Text>
        ) : null}
      </View>
      <Pressable onPress={close} accessibilityLabel="Close this notice" hitSlop={10} style={{ minWidth: 36, minHeight: 36, alignItems: 'center', justifyContent: 'center' }}>
        <Text style={{ fontFamily: fonts.ui, fontSize: 22, color: colors.faint }}>×</Text>
      </Pressable>
    </View>
  );
}

/* ── Settings → Messages from SALJOE TECH ─────────────────────────────────── */

const CHANNELS: Array<[hub.Channel, string]> = [['sms', 'SMS'], ['whatsapp', 'WhatsApp'], ['email', 'Email']];

export function SaljoeSettings() {
  const { colors } = useTheme();
  const [s, setS] = useState<Awaited<ReturnType<typeof hub.state>> | null>(null);
  const load = useCallback(() => { hub.state().then(setS).catch(() => {}); }, []);
  useEffect(load, [load]);

  if (!s) return <ActivityIndicator style={{ marginVertical: 18 }} />;

  const note = (t: string) => (
    <Text style={{ fontFamily: fonts.ui, fontSize: 13, lineHeight: 19, color: colors.soft, paddingVertical: 8 }}>{t}</Text>
  );

  const flipAll = async (on: boolean) => {
    await hub.setEnabled(on);
    load();
  };

  return (
    <View>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 46 }}>
        <Switch value={s.enabled} onValueChange={flipAll} />
        <Text style={{ flex: 1, fontFamily: fonts.ui, fontSize: 14, color: colors.ink }}>
          Let SALJOE TECH send product news and offers
        </Text>
      </View>
      {!s.enabled
        ? note('Switched off, this phone sends nothing to SALJOE TECH and shows no product news. Your licence still works exactly as before.')
        : !s.registered
          ? note('Not signed up yet. The sign-up card appears on the dashboard.')
          : (
            <>
              {note('Turning any of these off takes effect straight away. News about your own licence and your payments is not marketing and still reaches you.')}
              {CHANNELS.map(([ch, label]) => (
                <View key={ch} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 46 }}>
                  <Switch
                    value={!!s.consents[ch]}
                    onValueChange={async (v) => {
                      setS((p) => (p ? { ...p, consents: { ...p.consents, [ch]: v } } : p));   /* answer at once */
                      await hub.setConsent(ch, v).catch(() => {});
                      load();
                    }}
                  />
                  <Text style={{ flex: 1, fontFamily: fonts.ui, fontSize: 14, color: colors.ink }}>{label}</Text>
                </View>
              ))}
              {s.waiting > 0
                ? note(`Saved on this phone. ${s.waiting === 1 ? 'One change is' : `${s.waiting} changes are`} waiting for a connection — your choice already applies here.`)
                : null}
            </>
          )}
    </View>
  );
}

/* ── Invite a business ────────────────────────────────────────────────────── */

export function InviteBusiness() {
  const { colors } = useTheme();
  const [d, setD] = useState<Awaited<ReturnType<typeof hub.referral>> | null>(null);

  useEffect(() => {
    let dead = false;
    hub.referral().then((x) => { if (!dead) setD(x); }).catch(() => { if (!dead) setD({ code: '', reward: '', progress: null, offline: true }); });
    return () => { dead = true; };
  }, []);

  if (!d) return <ActivityIndicator style={{ marginVertical: 18 }} />;

  if (!d.code) {
    return (
      <Text style={{ fontFamily: fonts.ui, fontSize: 13, lineHeight: 19, color: colors.soft, paddingVertical: 10 }}>
        {d.offline
          ? 'Your code will appear once this phone has been online. Nothing is lost.'
          : 'No code yet.'}
      </Text>
    );
  }

  const words = `Join me on Genius POS from SALJOE TECH — it runs my shop's sales, stock and books.`
    + ` Use my code ${d.code} when you sign up.${d.reward ? ` ${d.reward}.` : ''}`;

  /* The SYSTEM share sheet: the shopkeeper picks WhatsApp, SMS or anything
     else, and picks who. We never ask for the phone's contacts, and the app
     never learns who they chose. */
  const share = () => { Share.share({ message: words }).catch(() => {}); };

  const p = d.progress || {};
  return (
    <View style={{ alignItems: 'center', paddingVertical: 6 }}>
      <Text style={{ fontFamily: fonts.uiExtra, fontSize: 30, letterSpacing: 6, color: colors.ink }}>{d.code}</Text>
      {d.reward ? (
        <Text style={{ fontFamily: fonts.uiBold, fontSize: 13.5, color: colors.ink, marginTop: 6 }}>{d.reward}</Text>
      ) : null}
      <Text style={{ fontFamily: fonts.ui, fontSize: 13, lineHeight: 19, color: colors.soft, textAlign: 'center', marginTop: 8, marginBottom: 14 }}>
        Give this code to another business. When they sign up with it, it is credited to you.
      </Text>
      <Btn title="Share" onPress={share} primary />
      {(p.signed_up || p.paid || p.rewarded) ? (
        <Text style={{ fontFamily: fonts.ui, fontSize: 12.5, color: colors.faint, marginTop: 14 }}>
          {p.signed_up || 0} signed up · {p.paid || 0} paying · {p.rewarded || 0} rewarded
        </Text>
      ) : null}
    </View>
  );
}

/** The whole Settings block, ready to drop into a settings screen. */
export function SaljoeSettingsBlock() {
  return (
    <>
      <SectionLabel>Messages from SALJOE TECH</SectionLabel>
      <Panel><SaljoeSettings /></Panel>
      <SectionLabel>Invite a business</SectionLabel>
      <Panel><InviteBusiness /></Panel>
    </>
  );
}
