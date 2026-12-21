import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import Feather from '@expo/vector-icons/Feather';
import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';

export default function DriverWorkActions({ publishLabel, expensesLabel, colors, onPublish, onExpenses, publishTestID = 'mytrips-publish-route' }) {
  return (
    <View style={styles.row} testID="driver-work-actions">
      <TouchableOpacity
        accessibilityRole="button"
        accessibilityLabel={publishLabel}
        testID={publishTestID}
        onPress={onPublish}
        style={[styles.button, { backgroundColor: colors.driverSoft, borderColor: colors.driverGlow }]}
      >
        <View style={[styles.plus, { backgroundColor: colors.driver }]}>
          <Feather name="plus" size={20} color={colors.driverOnAccent} />
        </View>
        <Text style={[styles.label, { color: colors.driverDeep }]}>{publishLabel}</Text>
      </TouchableOpacity>
      <TouchableOpacity
        accessibilityRole="button"
        accessibilityLabel={expensesLabel}
        testID="my-work-expenses-shortcut"
        onPress={onExpenses}
        style={[styles.button, { backgroundColor: colors.surface, borderColor: colors.border }]}
      >
        <MaterialCommunityIcons name="wallet-outline" size={22} color={colors.driver} />
        <Text style={[styles.label, { color: colors.text }]}>{expensesLabel}</Text>
        <Feather name="chevron-right" size={16} color={colors.textMuted} />
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', gap: 8, paddingHorizontal: 16, marginBottom: 10, alignItems: 'stretch' },
  button: { flex: 1, minWidth: 0, minHeight: 56, borderWidth: 1, borderRadius: 14, paddingHorizontal: 9, paddingVertical: 8, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7 },
  plus: { width: 26, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
  label: { flex: 1, flexShrink: 1, fontSize: 15, fontWeight: '700', textAlign: 'left' },
});
