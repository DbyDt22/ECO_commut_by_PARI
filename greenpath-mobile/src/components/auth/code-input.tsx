// Six-box numeric code input (Module 4 email verification).
//
// One real TextInput sits invisibly over the six boxes, so iOS one-time-code
// autofill (from Mail) and paste both work and land all digits at once;
// the boxes only display what it holds. Non-digits are stripped (a pasted
// "123 456" becomes 123456), and onComplete fires once, when the 6th digit
// arrives. Plain Pressable/TextInput only: works in Expo Go.
import { forwardRef, useImperativeHandle, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View, type TextInputInstance } from 'react-native';
import { colors, radii } from '../../lib/theme';

export const CODE_LENGTH = 6;

type CodeInputProps = {
  value: string;
  onChange: (code: string) => void;
  onComplete?: (code: string) => void;
  error?: boolean;
  disabled?: boolean;
  autoFocus?: boolean;
};

export type CodeInputHandle = { focus: () => void; blur: () => void };

const CodeInput = forwardRef<CodeInputHandle, CodeInputProps>(function CodeInput(
  { value, onChange, onComplete, error = false, disabled = false, autoFocus = true },
  ref,
) {
  const inputRef = useRef<TextInputInstance>(null);
  const [focused, setFocused] = useState(false);

  useImperativeHandle(ref, () => ({
    focus: () => inputRef.current?.focus(),
    blur: () => inputRef.current?.blur(),
  }));

  function handleChange(text: string) {
    const digits = text.replace(/\D/g, '').slice(0, CODE_LENGTH);
    onChange(digits);
    if (digits.length === CODE_LENGTH && value.length !== CODE_LENGTH) {
      onComplete?.(digits);
    }
  }

  const activeIndex = Math.min(value.length, CODE_LENGTH - 1);

  return (
    <Pressable
      accessibilityLabel={`Six-digit verification code, ${value.length} of 6 entered`}
      onPress={() => inputRef.current?.focus()}
      disabled={disabled}
      style={styles.row}
    >
      {Array.from({ length: CODE_LENGTH }, (_, index) => {
        const digit = value[index] ?? '';
        const isActive = focused && !disabled && index === activeIndex && value.length < CODE_LENGTH;
        return (
          <View
            key={index}
            style={[
              styles.box,
              digit !== '' && styles.boxFilled,
              isActive && styles.boxActive,
              error && styles.boxError,
              disabled && styles.boxDisabled,
            ]}
          >
            <Text style={styles.digit}>{digit}</Text>
          </View>
        );
      })}

      <TextInput
        ref={inputRef}
        value={value}
        onChangeText={handleChange}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        keyboardType="number-pad"
        inputMode="numeric"
        textContentType="oneTimeCode"
        autoComplete="one-time-code"
        maxLength={CODE_LENGTH}
        autoFocus={autoFocus}
        editable={!disabled}
        caretHidden
        contextMenuHidden={false}
        selectionColor="transparent"
        accessibilityLabel="Verification code"
        style={styles.hiddenInput}
      />
    </Pressable>
  );
});

export default CodeInput;

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 8,
    marginTop: 28,
    marginBottom: 10,
  },
  box: {
    flex: 1,
    aspectRatio: 0.82,
    maxWidth: 52,
    borderRadius: radii.sm,
    borderWidth: 1.5,
    borderColor: colors.borderAlt,
    backgroundColor: colors.card,
    alignItems: 'center',
    justifyContent: 'center',
  },
  boxFilled: {
    borderColor: colors.primaryMid,
    backgroundColor: colors.lightGreen,
  },
  boxActive: {
    borderColor: colors.primaryMid,
    borderWidth: 2.5,
  },
  boxError: {
    borderColor: colors.errorAlt,
    backgroundColor: '#FFF0EB',
  },
  boxDisabled: {
    opacity: 0.55,
  },
  digit: {
    fontSize: 24,
    fontWeight: '700',
    color: colors.primaryDark,
  },
  // Covers the whole row so a long-press anywhere opens Paste, but draws nothing.
  hiddenInput: {
    ...StyleSheet.absoluteFill,
    opacity: 0.015,
    color: 'transparent',
    fontSize: 1,
  },
});
