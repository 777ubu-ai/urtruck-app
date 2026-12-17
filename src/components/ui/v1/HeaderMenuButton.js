import React from "react";
import { TouchableOpacity, StyleSheet } from "react-native";
import Feather from "@expo/vector-icons/Feather";
import { useI18n } from "../../../utils/useI18n";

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
      accessibilityLabel={t('menu_profile_a11y')}
    >
      <Feather name="user" size={23} color="#FFFFFF" />
    </TouchableOpacity>
  );
}

const s = StyleSheet.create({
  btn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: "#168759",
    alignItems: "center",
    justifyContent: "center",
  },
});
