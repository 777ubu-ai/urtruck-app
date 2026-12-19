import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Feather from '@expo/vector-icons/Feather';
import { validExpenseDate, localExpenseDate } from '../utils/expenseModel';

export default function ExpenseDateField({ value, onChange, label, locale, colors }) {
  const [open, setOpen] = useState(false);
  const [month, setMonth] = useState(() => {
    const date = validExpenseDate(value) ? value : localExpenseDate();
    return new Date(Number(date.slice(0,4)), Number(date.slice(5,7)) - 1, 1, 12);
  });
  const year = month.getFullYear(), index = month.getMonth();
  const shift = delta => {
    const next = new Date(year, index + delta, 1, 12);
    if (next.getFullYear() >= 2000 && next.getFullYear() <= 2100) setMonth(next);
  };
  const dateFormat = options => {
    try { return new Intl.DateTimeFormat(locale || 'en-US', options); }
    catch { return new Intl.DateTimeFormat('en-US', options); }
  };
  const monthName = dateFormat({ month: 'long', year: 'numeric' }).format(month);
  const weekday = dateFormat({ weekday: 'short' });
  const offset = (month.getDay() + 6) % 7;
  const days = new Date(year, index + 1, 0).getDate();
  const iso = day => year + '-' + String(index + 1).padStart(2,'0') + '-' + String(day).padStart(2,'0');
  return <View style={styles.wrap}>
    <Text style={[styles.label, { color: colors.text }]}>{label}</Text>
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen(v => !v)}
      style={[styles.field, { borderColor: colors.border, backgroundColor: colors.surface }]}>
      <Feather name="calendar" size={18} color={colors.driver} />
      <Text style={{ color: colors.text, fontSize: 16 }}>{value}</Text>
      <Feather name={open ? 'chevron-up' : 'chevron-down'} size={18} color={colors.textMuted} />
    </Pressable>
    {open && <View style={[styles.calendar, { borderColor: colors.border, backgroundColor: colors.surface }]}>
      <View style={styles.header}>
        <Pressable accessibilityRole="button" onPress={() => shift(-1)} style={styles.arrow}>
          <Feather name="chevron-left" size={22} color={colors.text} /></Pressable>
        <Text style={[styles.label, { color: colors.text }]}>{monthName}</Text>
        <Pressable accessibilityRole="button" onPress={() => shift(1)} style={styles.arrow}>
          <Feather name="chevron-right" size={22} color={colors.text} /></Pressable>
      </View>
      <View style={styles.grid}>
        {Array.from({ length: 7 }, (_, i) => <View key={'w'+i} style={styles.cell}>
          <Text style={{ color: colors.textMuted, fontSize: 11 }}>{weekday.format(new Date(2024, 0, i + 1, 12))}</Text></View>)}
        {Array.from({ length: offset }, (_, i) => <View key={'e'+i} style={styles.cell} />)}
        {Array.from({ length: days }, (_, i) => {
          const day = i + 1, selected = value === iso(day);
          return <Pressable key={day} accessibilityRole="button" accessibilityState={{ selected }} accessibilityLabel={iso(day)}
            style={[styles.cell, selected && { backgroundColor: colors.driverSoft, borderRadius: 10 }]}
            onPress={() => { onChange(iso(day)); setOpen(false); }}>
            <Text style={{ color: selected ? colors.driver : colors.text, fontWeight: selected ? '800' : '400' }}>{day}</Text>
          </Pressable>;
        })}
      </View>
    </View>}
  </View>;
}
const styles = StyleSheet.create({
  wrap: { gap: 6 }, label: { fontSize: 15, fontWeight: '700' },
  field: { minHeight: 46, borderRadius: 12, borderWidth: 1, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', gap: 10 },
  calendar: { padding: 10, borderWidth: 1, borderRadius: 14 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  arrow: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  grid: { flexDirection: 'row', flexWrap: 'wrap' },
  cell: { width: '14.2857%', minHeight: 35, alignItems: 'center', justifyContent: 'center' },
});
