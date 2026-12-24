"use client"

import { useLocalStorageValue, useMountEffect } from "@react-hookz/web"

import { config } from "@/config"
import { isExistingWalletLoginEnabled } from "@/login/reown"

// Only methods that are currently enabled may become the default, so a
// `?login=` deep link to a disabled method cannot leave the login screen blank.
const getAcceptableLoginMethods = () => {
  const { google, facebook, pwless, testLogin } = config.enabledLoginOptions
  const isEnabledByMethod: Record<string, boolean> = {
    google,
    facebook,
    pwless,
    existingwallet: isExistingWalletLoginEnabled(),
    testlogin: !!(
      testLogin.enabled &&
      testLogin.masterSeed &&
      testLogin.userName
    ),
  }
  return Object.keys(isEnabledByMethod).filter(
    (method) => isEnabledByMethod[method],
  )
}

export const useDefaultLoginMethod = () => {
  const defaultLoginMethod = useLocalStorageValue<string>(
    "defaultLoginMethod",
    { defaultValue: "google" },
  )

  useMountEffect(() => {
    const searchParams = new URLSearchParams(window.location.search)
    const loginMethod = searchParams.get("login") ?? undefined
    setDefaultLoginMethod(loginMethod)
  })

  const setDefaultLoginMethod = (newValue?: string) => {
    let transformedValue = newValue?.toLowerCase()
    if (
      transformedValue === "pwdless" ||
      transformedValue === "auth0-pwdless-sms"
    ) {
      transformedValue = "pwless"
    }
    if (transformedValue === "master_seed") {
      transformedValue = "testlogin"
    }
    if (
      transformedValue === "existing_wallet" ||
      transformedValue === "existing-wallet"
    ) {
      transformedValue = "existingwallet"
    }
    if (
      transformedValue &&
      getAcceptableLoginMethods().includes(transformedValue)
    ) {
      defaultLoginMethod.set(transformedValue)
    }
  }

  return { defaultLoginMethod, setDefaultLoginMethod }
}
