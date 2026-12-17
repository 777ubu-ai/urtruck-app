// Кнопка профиля в правом верхнем углу основных экранов.

import React from "react";
import { View, TouchableOpacity, StyleSheet } from "react-native";
import Feather from "@expo/vector-icons/Feather";
import { useI18n } from "../../../utils/useI18n";

/**
 * Старые вызовы передают цвет заголовка. У иконки профиля свой фиксированный контраст.
 * @param {{navigation: {navigate: (name: string, params?: {role: string}) => void}, role?: string, color?: string, testID?: string}} props
 */
export default function HeaderMenuButton({
  navigation,
  role,
  testID = "header-menu-btn",
}) {
  const { t } = useI18n();
  return (
    <TouchableOpacity
      onPress={() =>
        navigation.navigate("Profile", role ? { role } : undefined)
      }
      style={s.btn}
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={t('tab_profile')}
    >
      <View style={s.circle}>
        <Feather name="user" size={21} color="#FFFFFF" />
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
  circle: { width: 36, height: 36, borderRadius: 18, backgroundColor: "#168759", alignItems: 'center', justifyContent: 'center' },
});
