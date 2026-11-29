/**
 * GETTING IN — the first thing the app shows, once.
 *
 * Three screens:
 *
 *   · `AuthGateScreen`   — sign in, or start an account
 *   · `SignInScreen`     — email and password, Google, or a code by email
 *   · `CreateAccountScreen` — names, email, confirmation code, password
 *
 * After this the app never asks again: it asks for the PIN the owner set for
 * each member of staff. The account is the shop's, the PIN is the person's.
 *
 * Where the server is not yet configured, the screens say so plainly and let
 * the shop set itself up on this device alone rather than pretending to sign
 * in. Nothing here invents a code or reports a sign-in that did not happen.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { View, Text, Alert, Image } from 'react-native';
import ScrollView from '../components/KeyScroll';
import { Pressable } from '../components/Press';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Path } from 'react-native-svg';
import { GP, DotGrid, BigCircle, BrandRow, Chips, ReceiptArt, GpField, GpButton, OrLine, KeypadIcon } from '../components/GpBrand';
import { APP_VERSION } from '../data/appVersion';
import { useTheme, fonts, radius } from '../theme';
import { useToast } from '../components/Toast';
import {
  Button, Field, Panel, SectionLabel, InfoBanner, StickyBar, ProgressBar, DetailRow,
} from '../components/ui';
import { Icon, IconName } from '../components/icons';
import { CodeInput, CodeSentNote, CodeState, useCooldown } from '../components/CodeInput';
import { Logo } from '../components/Logo';
import { useAuth } from '../data/AuthContext';
import { useAppData } from '../data/AppDataContext';
import { useAfterSignIn } from '../nav/afterSignIn';
import {
  emailLooksReal, checkPassword, codeLooksReal,
} from '../data/account';
import * as api from '../data/authApi';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import type { RootStackParamList } from '../nav/types';


/* ================================================================
   Shared furniture
   ================================================================ */

function Hero({ title, sub }: { title: string; sub: string }) {
  const { colors } = useTheme();
  return (
    <View style={{ gap: 9, marginBottom: 20 }}>
      <View style={{ marginBottom: 8 }}>
        <Logo size={52} />
      </View>
      <Text style={{ fontFamily: fonts.uiExtra, fontSize: 26, color: colors.ink, letterSpacing: -0.7 }}>
        {title}
      </Text>
      <Text style={{ fontFamily: fonts.ui, fontSize: 14, lineHeight: 20.5, color: colors.soft }}>
        {sub}
      </Text>
    </View>
  );
}

/** Shown wherever a screen would otherwise promise something the server must do. */
function NoServerNote({ what }: { what: string }) {
  return (
    <InfoBanner
      tone="warn"
      icon="cloud"
      text={'This app is not connected to an account server yet, so ' + what
        + ' Your books will live on this phone until it is connected, and nothing is backed up anywhere else.'}
    />
  );
}

/* ================================================================
   1 — sign in, or start
   ================================================================ */

type GateProps = NativeStackScreenProps<RootStackParamList, 'AuthGate'>;

/**
 * The front door: navy header with the logo, the line and the receipt, and the
 * sign-in form on a white sheet over it. The old landing card's two buttons are
 * now the form itself and "New to Genius Pro? Create an account" under it.
 */
export function AuthGateScreen({ navigation }: GateProps) {
  return <SignInPanel navigation={navigation} />;
}

/* ================================================================
   2 — signing in
   ================================================================ */

type SignInProps = NativeStackScreenProps<RootStackParamList, 'SignIn'>;

export function SignInScreen({ navigation }: SignInProps) {
  return <SignInPanel navigation={navigation} />;
}

function SignInPanel({ navigation }: { navigation: any }) {
  const insets = useSafeAreaInsets();
  const { adopt } = useAuth();
  const { db } = useAppData();
  const afterSignIn = useAfterSignIn();
  const { error, success } = useToast();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);

  /** Reset-by-code, shown in place of the password once asked for. */
  const [resetting, setResetting] = useState(false);
  /** Set when the server says no account uses this address. */
  const [noAccount, setNoAccount] = useState('');
  const [code, setCode] = useState('');
  const [fresh, setFresh] = useState('');
  const [codeState, setCodeState] = useState<CodeState>('idle');
  const [codeMsg, setCodeMsg] = useState('');
  const cooldown = useCooldown();

  const configured = api.serverConfigured();
  const emailOk = emailLooksReal(email);
  /** Books already on this phone, with someone who has a PIN: the Lock opens them. */
  const hasPinBook = !!(db?.onboarded && (db.users || []).some((u: any) => u.active && u.pin));

  async function checkCode(c: string) {
    setCodeState('checking'); setCodeMsg('');
    const v = await api.verifyCode(email.trim(), c, 'reset');
    if (!v.ok) { setCodeState('bad'); setCodeMsg(v.error.message); return; }
    setCodeState('ok');
  }

  async function doSignIn() {
    if (!emailOk) { error('Check the email address.'); return; }
    if (!password) { error('Enter your password.'); return; }
    setBusy(true);
    const r = await api.signIn(email.trim(), password);
    setBusy(false);
    if (!r.ok && r.error.failure === 'unknownEmail') { setNoAccount(email.trim()); return; }
    if (!r.ok) { error(r.error.message); return; }
    await adopt({
      email: r.value.email, name: r.value.name, method: 'password',
      verified: true, localOnly: false, id: r.value.accountId, refresh: r.value.refresh,
    });
    const { replacedBooks } = afterSignIn(r.value.email);
    success(replacedBooks
      ? 'Signed in as ' + r.value.email + ' — starting fresh books for this account'
      : 'Signed in as ' + r.value.email);
  }

  async function doGoogle() {
    // The Google flow needs a client id issued against the server's redirect,
    // so it cannot work before the server exists. Said plainly rather than
    // opening a browser that will fail.
    if (!configured) {
      Alert.alert(
        'Not connected yet',
        'Signing in with Google needs the account server, which this copy of the app is not connected to yet.',
      );
      return;
    }
    navigation.navigate('GoogleSignIn');
  }

  async function askCode() {
    if (!emailOk) { error('Enter your email first, and we will send a code to it.'); return; }
    if (cooldown.left > 0) return;
    setBusy(true);
    const r = await api.requestResetCode(email.trim());
    setBusy(false);
    if (!r.ok && r.error.failure === 'unknownEmail') { setNoAccount(email.trim()); return; }
    if (!r.ok) { error(r.error.message); return; }
    setCode(''); setCodeState('idle'); setCodeMsg('');
    cooldown.restart();
    setResetting(true);
  }

  async function doReset() {
    // The code is checked on its own first, so a wrong one is reported as a
    // wrong code rather than as a failed password change.
    if (codeState !== 'ok') {
      if (!codeLooksReal(code)) { setCodeState('bad'); setCodeMsg('Enter all six digits of the code.'); return; }
      await checkCode(code.trim());
      return;
    }
    const v = checkPassword(fresh, email);
    if (!v.ok) { error(v.why); return; }

    setBusy(true);
    const r = await api.resetPassword(email.trim(), code.trim(), fresh);
    setBusy(false);
    if (!r.ok) { error(r.error.message); return; }
    await adopt({
      email: r.value.email, name: r.value.name, method: 'otp',
      verified: true, localOnly: false, id: r.value.accountId, refresh: r.value.refresh,
    });
    afterSignIn(r.value.email);
    success('Password changed, and you are signed in');
  }

  const link = (label: string, onPress: () => void, align: 'flex-start' | 'flex-end' | 'center' = 'flex-end') => (
    <Pressable onPress={onPress} hitSlop={8} accessibilityRole="link" style={{ alignSelf: align, minHeight: 44, justifyContent: 'center' }}>
      <Text style={{ fontFamily: fonts.uiSemi, fontSize: 13, color: GP.blue }}>{label}</Text>
    </Pressable>
  );

  return (
    <View style={{ flex: 1, backgroundColor: GP.navy }}>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ flexGrow: 1 }} keyboardShouldPersistTaps="handled">
        {/* the navy header */}
        <View style={{ minHeight: 300, paddingTop: insets.top + 22, paddingHorizontal: 22, paddingBottom: 40, overflow: 'hidden' }}>
          <DotGrid />
          <BigCircle size={260} style={{ top: -110, right: -110 }} />
          <BrandRow />
          <View style={{ flexDirection: 'row', alignItems: 'flex-end', marginTop: 22 }}>
            <View style={{ flex: 1, gap: 14, paddingRight: 8 }}>
              <Text style={{ fontFamily: fonts.uiExtra, fontSize: 32, lineHeight: 36, color: '#fff', letterSpacing: -0.8 }}>Your money, upgraded.</Text>
              <Chips />
            </View>
            <View style={{ marginRight: -10, marginBottom: -34 }}><ReceiptArt width={118} /></View>
          </View>
        </View>

        {/* the white sheet with the form */}
        <View style={{ flex: 1, marginTop: -18, backgroundColor: '#fff', borderTopLeftRadius: 18, borderTopRightRadius: 18, paddingHorizontal: 22, paddingTop: 24, paddingBottom: insets.bottom + 20, gap: 14 }}>
          <View>
            <Text style={{ fontFamily: fonts.uiExtra, fontSize: 26, color: GP.navy, letterSpacing: -0.6 }}>{resetting ? 'Check your email' : 'Sign in'}</Text>
            <Text style={{ fontFamily: fonts.ui, fontSize: 13.5, color: GP.mut, marginTop: 4 }}>
              {resetting ? 'Enter the six-digit one-time code we emailed you, then choose a new password.' : 'With the email that owns the business'}
            </Text>
          </View>

          {!configured ? <NoServerNote what="it cannot sign you in." /> : null}

          {resetting ? (
            <>
              <CodeInput
                value={code}
                onChange={(v) => { setCode(v); if (codeState === 'bad') setCodeState('idle'); }}
                onComplete={checkCode}
                state={codeState}
                message={codeState === 'ok' ? 'Code confirmed. Choose a new password.' : codeMsg}
              />
              {codeState === 'ok' ? (
                <GpField icon="lock" label="New password" value={fresh} onChangeText={setFresh} secure placeholder="At least 8 characters" autoFocus />
              ) : (
                <CodeSentNote to={email.trim()} left={cooldown.left} busy={busy} onResend={askCode} />
              )}
              <GpButton testID="signin-go" label={codeState === 'ok' ? 'Change password and sign in' : 'Check the code'} loading={busy} onPress={doReset} />
              {link('Back to password sign-in', () => setResetting(false), 'center')}
            </>
          ) : (
            <>
              <GpField
                icon="mail" label="Owner email" value={email} onChangeText={(t) => { setEmail(t); setNoAccount(''); }}
                placeholder="Your email address" autoCapitalize="none" keyboardType="email-address" autoComplete="email"
              />
              <GpField icon="lock" label="Password" value={password} onChangeText={setPassword} secure placeholder="Your password" autoComplete="password" />
              <View style={{ marginTop: -8 }}>{link('Forgot password? Reset with an email code', askCode)}</View>

              {noAccount ? (
                <View style={{ padding: 16, borderRadius: 6, backgroundColor: GP.blueSoft, borderWidth: 1, borderColor: GP.blue }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                    <Icon name="user" size={18} color={GP.blue} />
                    <Text style={{ flex: 1, fontFamily: fonts.uiBold, fontSize: 14, color: GP.ink }}>No account uses this email</Text>
                  </View>
                  <Text style={{ fontFamily: fonts.ui, fontSize: 12.5, lineHeight: 19, color: GP.mut, marginTop: 6 }}>
                    {noAccount} is not registered yet. Check the spelling, or create an account with it. It takes a minute and starts a {7}-day free trial.
                  </Text>
                  <View style={{ marginTop: 12 }}>
                    <GpButton label="Create an account" onPress={() => navigation.replace('CreateAccount', { email: noAccount })} />
                  </View>
                </View>
              ) : null}

              <GpButton testID="signin-go" label="Sign in" loading={busy} onPress={doSignIn} />
              <OrLine />
              <GpButton variant="out" label="Continue with Google" icon={<GoogleMark />} onPress={doGoogle} />
              {hasPinBook ? (
                <GpButton variant="out" label="Already set up here? Use your PIN" icon={<KeypadIcon />} onPress={() => navigation.navigate('PinLock')} />
              ) : null}
              {/* the no-account card above already offers it, with the email filled in */}
              {noAccount ? null : <Pressable onPress={() => navigation.navigate('CreateAccount')} hitSlop={8} accessibilityRole="link" style={{ minHeight: 44, justifyContent: 'center' }}>
                <Text style={{ fontFamily: fonts.ui, fontSize: 13, color: GP.mut, textAlign: 'center' }}>
                  New to Genius Pro?{' '}
                  <Text style={{ fontFamily: fonts.uiBold, color: GP.blue }}>Create an account</Text>
                </Text>
              </Pressable>}
            </>
          )}

          <View style={{ flex: 1 }} />
          <Text style={{ fontFamily: fonts.ui, fontSize: 12, color: GP.mut, textAlign: 'center' }}>
            Powered by <Text style={{ fontFamily: fonts.uiBold, color: GP.ink }}>SALJOE TECH</Text> · v{APP_VERSION}
          </Text>
        </View>
      </ScrollView>
    </View>
  );
}

/** Google's four-colour G, for the outlined button. */
function GoogleMark() {
  return (
    <Svg width={18} height={18} viewBox="0 0 48 48">
      <Path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
      <Path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
      <Path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z" />
      <Path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 38.2 44 33 44 24c0-1.3-.1-2.4-.4-3.5z" />
    </Svg>
  );
}

/* ================================================================
   3 — creating an account
   ================================================================ */

const STEPS = ['You', 'Email', 'Confirm', 'Password'] as const;

const HEADS: { title: string; sub: string; icon: IconName }[] = [
  { title: 'Who owns the business?', sub: 'Your name goes on the account and on the licence.', icon: 'user' },
  { title: 'Your email address', sub: 'This is how you sign in, recover the books and hold the licence.', icon: 'doc' },
  { title: 'Enter the code', sub: 'We emailed you a six-digit one-time code.', icon: 'lock' },
  { title: 'Choose a password', sub: 'The one thing standing between someone and your books.', icon: 'lock' },
];

type CreateProps = NativeStackScreenProps<RootStackParamList, 'CreateAccount'>;

export function CreateAccountScreen({ navigation, route }: CreateProps) {
  const { colors } = useTheme();
  const { adopt } = useAuth();
  const { startFreshBook } = useAppData();
  const { error, success } = useToast();

  const [at, setAt] = useState(0);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState(route?.params?.email || '');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [codeState, setCodeState] = useState<CodeState>('idle');
  const [codeMsg, setCodeMsg] = useState('');
  const cooldown = useCooldown();

  const configured = api.serverConfigured();
  const verdict = useMemo(() => checkPassword(password, email), [password, email]);

  /** Checked the moment the sixth digit is in; right moves straight on. */
  async function checkCode(c: string) {
    setCodeState('checking'); setCodeMsg('');
    const v = await api.verifyCode(email.trim(), c, 'signup');
    if (!v.ok) { setCodeState('bad'); setCodeMsg(v.error.message); return; }
    setCodeState('ok');
    setTimeout(() => setAt((i) => (steps[i] === 'Confirm' ? i + 1 : i)), 650);
  }

  /**
   * Without a server there is nobody to send a code, so that step is skipped
   * rather than faked. The account is marked unverified and local-only, and the
   * app says so instead of implying the address was checked.
   */
  const steps = configured ? STEPS : STEPS.filter((s) => s !== 'Confirm');
  const head = HEADS[STEPS.indexOf(steps[at])];

  async function next() {
    const which = steps[at];

    if (which === 'You') {
      if (name.trim().length < 2) { error('Enter your name.'); return; }
    }

    if (which === 'Email') {
      if (!emailLooksReal(email)) { error('Check the email address.'); return; }
      if (configured && !sent) {
        setBusy(true);
        const r = await api.requestSignUpCode(email.trim(), name.trim());
        setBusy(false);
        if (!r.ok) { error(r.error.message); return; }
        setSent(true);
        setCode(''); setCodeState('idle');
        cooldown.restart();
      }
    }

    if (which === 'Confirm') {
      // Checked here, not at the end. Discovering a mistyped digit only after
      // choosing a password means being thrown back three screens for something
      // that could have been said immediately.
      if (codeState !== 'ok') {
        if (!codeLooksReal(code)) { setCodeState('bad'); setCodeMsg('Enter all six digits of the code.'); return; }
        await checkCode(code.trim());
        return;
      }
    }

    if (which === 'Password') {
      if (!verdict.ok) { error(verdict.why); return; }
      if (password !== again) { error('The two passwords do not match.'); return; }
      await finish();
      return;
    }

    setAt((i) => i + 1);
  }

  async function finish() {
    if (configured) {
      setBusy(true);
      const r = await api.completeSignUp({
        email: email.trim(), name: name.trim(), phone: phone.trim() || undefined,
        code: code.trim(), password,
      });
      setBusy(false);
      if (!r.ok) { error(r.error.message); return; }
      await adopt({
        email: r.value.email, name: r.value.name, phone: phone.trim(), method: 'password',
        verified: true, localOnly: false, id: r.value.accountId, refresh: r.value.refresh,
      });
    } else {
      // Honest about what this is: an account on this phone and nowhere else.
      await adopt({
        email: email.trim(), name: name.trim(), phone: phone.trim(),
        method: 'password', verified: false, localOnly: true,
      });
    }
    // A new account opens on empty books. The demo shop the app ships with is
    // useful for looking around and wrong for somebody who has just signed up:
    // they would have to find and delete a stranger's stock and five million
    // shillings of opening balances before any figure could be trusted.
    startFreshBook({ ownerName: name.trim(), ownerEmail: email.trim() });
    navigation.replace('Onboarding');
  }

  async function resend() {
    if (cooldown.left > 0) return;
    setBusy(true);
    const r = await api.requestSignUpCode(email.trim(), name.trim());
    setBusy(false);
    if (!r.ok) { error(r.error.message); return; }
    setCode(''); setCodeState('idle'); setCodeMsg('');
    cooldown.restart();
    success('A new code is on its way. The earlier one no longer works.');
  }

  const strengthWord = ['Too short', 'Weak', 'Good', 'Strong'][verdict.strength];
  const strengthTone = [colors.danger, colors.danger, colors.warn, colors.good][verdict.strength];

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <ScrollView contentContainerStyle={{ padding: 20, paddingBottom: 130 }} keyboardShouldPersistTaps="handled">
        <ProgressBar pct={((at + 1) / steps.length) * 100} />
        <View style={{ height: 16 }} />
        <Hero title={head.title} sub={head.sub} />

        {steps[at] === 'You' ? (
          <>
            <Panel>
              <Field icon="user" label="Your full name" value={name} onChangeText={setName} placeholder="Your full name" />
              <Field icon="phone" label="Phone" value={phone} onChangeText={setPhone} placeholder="Optional" />
            </Panel>
            {!configured ? <><View style={{ height: 14 }} /><NoServerNote what="it cannot create your account online yet." /></> : null}
          </>
        ) : null}

        {steps[at] === 'Email' ? (
          <>
            <Panel>
              <Field
                icon="doc" label="Owner email" value={email} onChangeText={(t) => { setEmail(t); setSent(false); }}
                placeholder="Your email address" autoCapitalize="none"
              />
            </Panel>
            <View style={{ height: 14 }} />
            <InfoBanner
              tone="neutral"
              icon="bulb"
              text="Use an address you will still have in a few years. It is how you sign in, how a lost phone is recovered, and what your licence is tied to."
            />
          </>
        ) : null}

        {steps[at] === 'Confirm' ? (
          <>
            <CodeInput
              value={code}
              onChange={(v) => { setCode(v); if (codeState === 'bad') setCodeState('idle'); }}
              onComplete={checkCode}
              state={codeState}
              message={codeState === 'ok' ? 'Email confirmed' : codeMsg}
            />
            <CodeSentNote to={email.trim()} left={cooldown.left} busy={busy} onResend={resend} />
          </>
        ) : null}

        {steps[at] === 'Password' ? (
          <>
            <Panel>
              <Field icon="lock" label="Password" value={password} onChangeText={setPassword} secure placeholder="At least 8 characters" />
              <Field icon="lock" label="Type it again" value={again} onChangeText={setAgain} secure placeholder="The same password" />
            </Panel>
            {password ? (
              <Text style={{ fontFamily: fonts.uiSemi, fontSize: 12.5, color: strengthTone, marginTop: 10 }}>
                {strengthWord}{verdict.ok ? '' : ' — ' + verdict.why}
              </Text>
            ) : null}
            <View style={{ height: 14 }} />
            <InfoBanner
              tone="neutral"
              icon="bulb"
              text="This password is for the account. Day to day, you and your staff will unlock the app with a four-digit PIN instead."
            />
          </>
        ) : null}
      </ScrollView>

      <StickyBar>
        <View style={{ flexDirection: 'row', gap: 10 }}>
          <View style={{ flex: 1 }}>
            <Button
              label={at === 0 ? 'Back' : 'Back'}
              onPress={() => (at === 0 ? navigation.goBack() : setAt((i) => i - 1))}
            />
          </View>
          <View style={{ flex: 1.4 }}>
            <Button
              label={steps[at] === 'Password' ? 'Create account' : 'Next'}
              variant="pri"
              loading={busy}
              onPress={next}
            />
          </View>
        </View>
      </StickyBar>
    </View>
  );
}
