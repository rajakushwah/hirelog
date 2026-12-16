import React from "react";
import { View } from "react-native";
import { Tabs } from "expo-router";
import { SafeAreaInsetsContext, useSafeAreaInsets } from "react-native-safe-area-context";
import { House, Briefcase, CalendarBlank, Question, User } from "phosphor-react-native";
import { useAuth } from "@/src/auth-context";
import { useApplicationLimitBanner } from "@/src/billing";
import { ApplicationLimitBanner } from "@/src/components/Pro";
import { useInterviewReminders } from "@/src/reminders";
import { useTheme } from "@/src/theme";

export default function TabsLayout() {
  const { colors } = useTheme();
  const { user } = useAuth();
  const insets = useSafeAreaInsets();
  useInterviewReminders(!!user);
  const limitBanner = useApplicationLimitBanner(!!user);

  return (
    <View style={{ flex: 1, backgroundColor: colors.surface }}>
      {limitBanner.visible && limitBanner.cap !== null ? (
        <ApplicationLimitBanner
          used={limitBanner.used}
          cap={limitBanner.cap}
          priceInr={limitBanner.priceInr}
          onDismiss={limitBanner.dismiss}
          topInset={insets.top}
        />
      ) : null}
      <SafeAreaInsetsContext.Provider value={limitBanner.visible ? { ...insets, top: 0 } : insets}>
        <Tabs
          screenOptions={{
            headerShown: false,
            tabBarActiveTintColor: colors.brandPrimary,
            tabBarInactiveTintColor: colors.muted,
            tabBarStyle: {
              backgroundColor: colors.surfaceSecondary,
              borderTopColor: colors.border,
            },
            tabBarLabelStyle: { fontSize: 10, fontWeight: "600" },
            tabBarItemStyle: { alignSelf: "center" },
          }}
        >
          <Tabs.Screen
            name="index"
            options={{
              title: "Dashboard",
              tabBarIcon: ({ color, focused }) => (
                <House color={color} size={22} weight={focused ? "fill" : "regular"} />
              ),
            }}
          />
          <Tabs.Screen
            name="applications"
            options={{
              title: "Apps",
              tabBarIcon: ({ color, focused }) => (
                <Briefcase color={color} size={22} weight={focused ? "fill" : "regular"} />
              ),
            }}
          />
          <Tabs.Screen
            name="interviews"
            options={{
              title: "Interviews",
              tabBarIcon: ({ color, focused }) => (
                <CalendarBlank color={color} size={22} weight={focused ? "fill" : "regular"} />
              ),
            }}
          />
          <Tabs.Screen
            name="questions"
            options={{
              title: "Questions",
              tabBarIcon: ({ color, focused }) => (
                <Question color={color} size={22} weight={focused ? "fill" : "regular"} />
              ),
            }}
          />
          <Tabs.Screen
            name="profile"
            options={{
              title: "Profile",
              tabBarIcon: ({ color, focused }) => (
                <User color={color} size={22} weight={focused ? "fill" : "regular"} />
              ),
            }}
          />
        </Tabs>
      </SafeAreaInsetsContext.Provider>
    </View>
  );
}
