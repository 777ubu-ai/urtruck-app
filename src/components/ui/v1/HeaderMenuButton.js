// HeaderMenuButton — единая кнопка ☰ (top-right) для входа в Профиль/меню.
//
// Паттерн inDrive / Yandex Go: профиль и настройки открываются из «гамбургера»
// в правом верхнем углу как pushed-экран, а не как вкладка таб-бара. Ставится
// в шапку всех основных вкладок (Лента, Мои рейсы, Очередь, Чаты, Сделки),
// чтобы доступ к профилю был всегда под рукой и одинаковый.
//
// Роль передаётся дальше в Profile, чтобы экран открылся в нужной теме
// (driver — изумруд, client — янтарь). Работает и для гостя: маршрут Profile
// зарегистрирован и в гостевом стеке (показывает приглашение зарегистрироваться).

import React from "react";
import { TouchableOpacity, StyleSheet, View } from "react-native";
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
      hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={t('menu_profile_a11y')}
    >
      <View style={s.iconCircle}>
        <Feather name="user" size={19} color="#FFFFFF" />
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
  iconCircle: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#168759",
  },
});
