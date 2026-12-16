// Кнопка профиля в правом верхнем углу основных экранов.

import React from "react";
import { View, TouchableOpacity, StyleSheet } from "react-native";
import Feather from "@expo/vector-icons/Feather";
import { useV1Colors } from "../../../theme/designV1";
import { useI18n } from "../../../utils/useI18n";

export default function HeaderMenuButton({
  navigation,
  role,
  color,
  testID = "header-menu-btn",
}) {
  const colors = useV1Colors();
  const { t } = useI18n();
  return (
    <TouchableOpacity
      onPress={() =>
        navigation.navigate("Profile", role ? { role } : undefined)
      }
      style={s.btn}
      hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={t('tab_profile')}
    >
      <View style={[s.circle, { borderColor: color || colors.text }]}>
        <Feather name="user" size={18} color={color || colors.text} />
      </View>
    </TouchableOpacity>
  );
}

const s = StyleSheet.create({
  btn: {
    width: 44,
    height: 44,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  circle: { width: 30, height: 30, borderRadius: 15, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center' },
});
