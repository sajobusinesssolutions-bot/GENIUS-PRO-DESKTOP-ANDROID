/**
 * The Genius POS look for the doors into the app: the navy panel with its dot
 * grid and big circle, the logo row, the Sell / Stock / Profit chips, the
 * receipt drawing, the sign-in fields and buttons, and the Lock's dots and
 * keypad. Used by AuthScreens (sign in) and PinLockScreen.
 *
 * The receipt is a picture, not data: SALJOE MINI MART and its lines never
 * come from the books.
 */
import React, { useEffect, useRef, useState } from 'react';
import { View, Text, TextInput, Pressable, Animated, Image, ActivityIndicator, StyleProp, ViewStyle, TextInputProps } from 'react-native';
import Svg, { Defs, Pattern, Circle, Rect, Path, G, Line, Text as SvgText } from 'react-native-svg';
import { fonts } from '../theme';
import { Icon, IconName } from './icons';

export const GP = {
  navy: '#0e2a52', navyC: '#123566', blue: '#1a73e8', orange: '#ff6a13',
  ink: '#0f1f3a', mut: '#5f6b7d', line: '#dde2ea', page: '#e8ebf0', home: '#eef1f5',
  green: '#16976a', greenSoft: '#e6f5ee', orangeSoft: '#fff0e6', blueSoft: '#e8f1fd', red: '#d94c4c',
};

const MARK = require('../../assets/genius-mark.png');

/** The faint dot grid over navy: 1 px dots every 16 px. */
export function DotGrid() {
  return (
    <Svg style={{ position: 'absolute', left: 0, top: 0, right: 0, bottom: 0 }} width="100%" height="100%" pointerEvents="none">
      <Defs>
        <Pattern id="gpdots" x="0" y="0" width="16" height="16" patternUnits="userSpaceOnUse">
          <Circle cx="8" cy="8" r="1" fill="rgba(255,255,255,0.09)" />
        </Pattern>
      </Defs>
      <Rect x="0" y="0" width="100%" height="100%" fill="url(#gpdots)" />
    </Svg>
  );
}

export function BigCircle({ size = 300, style }: { size?: number; style?: StyleProp<ViewStyle> }) {
  return <View pointerEvents="none" style={[{ position: 'absolute', width: size, height: size, borderRadius: size / 2, backgroundColor: GP.navyC }, style]} />;
}

export function BrandRow({ size = 32 }: { size?: number }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 9 }}>
      <Image source={MARK} style={{ width: size, height: size, borderRadius: size * 0.22 }} accessibilityLabel="Genius POS" />
      <Text style={{ fontFamily: fonts.uiExtra, fontSize: 17, color: '#fff', letterSpacing: -0.2 }}>Genius POS</Text>
    </View>
  );
}

const WORDS = ['Sell', 'Stock', 'Profit'];
/** Sell / Stock / Profit, the lit one moving along every couple of seconds. */
export function Chips() {
  const [on, setOn] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setOn((i) => (i + 1) % WORDS.length), 2200);
    return () => clearInterval(t);
  }, []);
  return (
    <View style={{ flexDirection: 'row', gap: 7 }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {WORDS.map((w, i) => (
        <View key={w} style={{
          paddingVertical: 6, paddingHorizontal: 13, borderRadius: 999, borderWidth: 1,
          borderColor: i === on ? 'rgba(255,255,255,0.45)' : 'rgba(255,255,255,0.18)',
          backgroundColor: i === on ? 'rgba(255,255,255,0.16)' : 'transparent',
        }}>
          <Text style={{ fontFamily: fonts.uiBold, fontSize: 12.5, color: i === on ? '#fff' : 'rgba(255,255,255,0.6)' }}>{w}</Text>
        </View>
      ))}
    </View>
  );
}

/** The receipt hanging from a navy bar, a −10% tag and two coins (viewBox 320×360). */
export function ReceiptArt({ width = 160 }: { width?: number }) {
  const rows: [string, string][] = [['Sugar 1 kg × 2', '9,000'], ['Bread', '4,500'], ['Bar soap × 3', '6,000'], ['Airtime', '5,000']];
  const zig: string[] = [];
  for (let i = 0, x = 244; x > 62; i++, x -= 7) zig.push(`L${Math.max(62, x - 7)},${i % 2 ? 310 : 318}`);
  const bars = [3, 1, 2, 1, 3, 2, 1, 1, 3, 1, 2, 2, 1, 3, 1, 2, 1, 3, 2, 1, 1, 2, 3, 1];
  let bx = 92;
  return (
    <Svg width={width} height={(width * 360) / 320} viewBox="0 0 320 360" accessibilityLabel="A shop receipt">
      <Rect x="40" y="8" width="240" height="16" rx="8" fill="#081d3d" />
      <Rect x="54" y="14" width="212" height="4" rx="2" fill={GP.navyC} />
      <Path d={`M66,30 H248 V324 L66,324 Z`} fill="rgba(0,0,0,0.18)" />
      <Path d={`M62,16 H244 V310 ${zig.join(' ')} L62,310 Z`} fill="#fff" />
      <SvgText x="153" y="50" textAnchor="middle" fontSize="13" fontFamily={fonts.uiExtra} fill={GP.ink}>SALJOE MINI MART</SvgText>
      <SvgText fontFamily={fonts.ui} x="153" y="66" textAnchor="middle" fontSize="8.5" fill={GP.mut}>Kampala · Till 1</SvgText>
      <Line x1="76" x2="230" y1="78" y2="78" stroke="#c9d0da" strokeDasharray="3 3" />
      {rows.map(([n, v], i) => (
        <G key={n}>
          <SvgText fontFamily={fonts.ui} x="78" y={98 + i * 20} fontSize="10" fill={GP.ink}>{n}</SvgText>
          <SvgText fontFamily={fonts.ui} x="228" y={98 + i * 20} fontSize="10" fill={GP.ink} textAnchor="end">{v}</SvgText>
        </G>
      ))}
      <Line x1="76" x2="230" y1="172" y2="172" stroke="#c9d0da" strokeDasharray="3 3" />
      <SvgText x="78" y="192" fontSize="11" fontFamily={fonts.uiExtra} fill={GP.ink}>Total UGX</SvgText>
      <SvgText x="228" y="192" fontSize="12" fontFamily={fonts.uiExtra} fill={GP.ink} textAnchor="end">24,500</SvgText>
      {bars.map((w, i) => { const x = bx; bx += w + 2; return <Rect key={i} x={x} y="214" width={w} height="34" fill={GP.ink} />; })}
      <SvgText fontFamily={fonts.ui} x="153" y="272" textAnchor="middle" fontSize="9" fill={GP.mut}>Thank you · come again</SvgText>
      <G transform="translate(236 70) rotate(22)">
        <Path d="M0,0 H58 L72,16 L58,32 H0 Z" fill={GP.orange} />
        <Circle cx="60" cy="16" r="3.6" fill="#fff" />
        <SvgText x="26" y="21.5" textAnchor="middle" fontSize="14" fontFamily={fonts.uiExtra} fill="#fff">−10%</SvgText>
      </G>
      <Circle cx="46" cy="298" r="22" fill={GP.orange} />
      <Circle cx="46" cy="298" r="15" fill="none" stroke="#ffd2b3" strokeWidth="2" />
      <Circle cx="74" cy="322" r="17" fill="#ffb27a" />
      <Circle cx="74" cy="322" r="11" fill="none" stroke="#fff3ea" strokeWidth="2" />
    </Svg>
  );
}

/* ---------------- the sign-in form ---------------- */

const EyeIcon = ({ off }: { off: boolean }) => (
  <Svg width={20} height={20} viewBox="0 0 24 24" fill="none" stroke={GP.mut} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
    {off ? <>
      <Path d="M3 3l18 18" />
      <Path d="M10.6 5.1A10.6 10.6 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-3.2 4.1M6.6 6.6A17 17 0 0 0 2 12s3.6 7 10 7a10 10 0 0 0 5.4-1.6" />
      <Path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" />
    </> : <>
      <Path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" />
      <Circle cx="12" cy="12" r="3" />
    </>}
  </Svg>
);

export const KeypadIcon = ({ color = GP.ink }: { color?: string }) => (
  <Svg width={18} height={18} viewBox="0 0 24 24" fill={color}>
    {[5, 12, 19].map((y) => [6, 12, 18].map((x) => <Circle key={x + ':' + y} cx={x} cy={y - 1} r={1.6} />))}
  </Svg>
);

export function GpField({ icon, label, secure, ...rest }: { icon: IconName; label: string; secure?: boolean } & TextInputProps) {
  const [focus, setFocus] = useState(false);
  const [show, setShow] = useState(false);
  return (
    <View style={{ gap: 6 }}>
      <Text style={{ fontFamily: fonts.uiBold, fontSize: 12.5, color: GP.ink }}>{label}</Text>
      <View style={{
        flexDirection: 'row', alignItems: 'center', gap: 9, height: 48, borderRadius: 6, borderWidth: 1,
        borderColor: focus ? GP.blue : GP.line, paddingLeft: 12, paddingRight: secure ? 4 : 12, backgroundColor: '#fff',
      }}>
        <Icon name={icon} size={18} color={GP.mut} />
        <TextInput
          {...rest}
          secureTextEntry={secure && !show}
          placeholderTextColor="#98a2b3"
          onFocus={(e) => { setFocus(true); rest.onFocus?.(e); }}
          onBlur={(e) => { setFocus(false); rest.onBlur?.(e); }}
          style={{ flex: 1, fontFamily: fonts.ui, fontSize: 15, color: GP.ink, paddingVertical: 0, height: '100%' }}
        />
        {secure ? (
          <Pressable onPress={() => setShow((v) => !v)} accessibilityRole="button" accessibilityLabel={show ? 'Hide the password' : 'Show the password'}
            hitSlop={4} style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
            <EyeIcon off={show} />
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

export function GpButton({ label, onPress, variant = 'pri', icon, loading, disabled, testID }: {
  label: string; onPress: () => void; variant?: 'pri' | 'out' | 'navy'; icon?: React.ReactNode; loading?: boolean; disabled?: boolean; testID?: string;
}) {
  const pri = variant === 'pri' || variant === 'navy';
  const bg = variant === 'pri' ? GP.blue : variant === 'navy' ? GP.navy : '#fff';
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      disabled={disabled || loading}
      style={({ pressed }) => ({
        minHeight: 48, borderRadius: 6, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9,
        paddingHorizontal: 14, backgroundColor: bg, borderWidth: pri ? 0 : 1, borderColor: GP.line,
        opacity: disabled ? 0.55 : pressed ? 0.85 : 1,
      })}
    >
      {loading ? <ActivityIndicator color={pri ? '#fff' : GP.ink} /> : icon}
      <Text style={{ fontFamily: fonts.uiBold, fontSize: 14.5, color: pri ? '#fff' : GP.ink }}>{label}</Text>
    </Pressable>
  );
}

export function OrLine() {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
      <View style={{ flex: 1, height: 1, backgroundColor: GP.line }} />
      <Text style={{ fontFamily: fonts.ui, fontSize: 12.5, color: GP.mut }}>or</Text>
      <View style={{ flex: 1, height: 1, backgroundColor: GP.line }} />
    </View>
  );
}

/* ---------------- the Lock ---------------- */

/** Four outlined dots that fill white as the PIN is typed, and shake on a wrong one. */
export function LockDots({ filled, error }: { filled: number; error: boolean }) {
  const shake = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!error) return;
    shake.setValue(0);
    Animated.sequence([12, -12, 8, -8, 4, 0].map((x) => Animated.timing(shake, { toValue: x, duration: 45, useNativeDriver: true }))).start();
  }, [error, shake]);
  return (
    <Animated.View accessibilityLabel={filled + ' of 4 digits entered'} style={{ flexDirection: 'row', justifyContent: 'center', gap: 18, transform: [{ translateX: shake }] }}>
      {[0, 1, 2, 3].map((i) => {
        const on = i < filled;
        return <View key={i} style={{ width: 16, height: 16, borderRadius: 8, borderWidth: 2, borderColor: error ? '#ff9b91' : on ? '#fff' : 'rgba(255,255,255,0.75)', backgroundColor: on && !error ? '#fff' : 'transparent' }} />;
      })}
    </Animated.View>
  );
}

const BackspaceIcon = () => (
  <Svg width={24} height={24} viewBox="0 0 24 24" fill="none" stroke={GP.mut} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
    <Path d="M9 6h10a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H9l-6-6z" /><Path d="M12 10l4 4M16 10l-4 4" />
  </Svg>
);

/** 3×4 grey keys: 1–9, Clear, 0, backspace. Digits are labelled with the digit itself. */
export function GpKeypad({ onKey, size = 58, gap = 8, disabled }: { onKey: (k: string) => void; size?: number; gap?: number; disabled?: boolean }) {
  const rows = [['1', '2', '3'], ['4', '5', '6'], ['7', '8', '9'], ['clear', '0', 'del']];
  return (
    <View style={{ gap }}>
      {rows.map((row, r) => (
        <View key={r} style={{ flexDirection: 'row', gap }}>
          {row.map((k) => (
            <Pressable
              key={k}
              disabled={disabled}
              onPress={() => onKey(k)}
              accessibilityRole="button"
              accessibilityLabel={k === 'del' ? 'Delete' : k === 'clear' ? 'Clear' : k}
              style={({ pressed }) => ({ flex: 1, height: size, borderRadius: 6, backgroundColor: pressed ? '#d6dde7' : '#eef1f5', alignItems: 'center', justifyContent: 'center' })}
            >
              {k === 'del' ? <BackspaceIcon />
                : <Text style={{ fontFamily: k === 'clear' ? fonts.uiSemi : fonts.uiBold, fontSize: k === 'clear' ? 14 : 22, color: k === 'clear' ? GP.mut : GP.ink }}>{k === 'clear' ? 'Clear' : k}</Text>}
            </Pressable>
          ))}
        </View>
      ))}
    </View>
  );
}

/** The outlined "Locked" pill with a lock icon. */
export function LockedPill() {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 1, borderColor: 'rgba(255,255,255,0.35)', borderRadius: 999, paddingVertical: 5, paddingHorizontal: 11 }}>
      <Icon name="lock" size={13} color="#fff" />
      <Text style={{ fontFamily: fonts.uiBold, fontSize: 12, color: '#fff' }}>Locked</Text>
    </View>
  );
}

/** The time and date, ticking. */
export function useClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 10000); return () => clearInterval(t); }, []);
  return {
    time: now.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }),
    date: now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }),
  };
}
