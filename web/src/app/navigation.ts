const market = "/willowbay/index.html";

export function navigationItems(user: { email?: string } | null) {
  const marketLinks = [
    { href: "/specialists", label: "Specialists" },
    { href: market + "#village", label: "Village" },
    { href: market + "#listings", label: "DigiListings" },
    { href: market + "#purchased", label: "Purchased" },
  ];
  return marketLinks.concat(user ? [
    { href: "/wallet", label: "Wallet" },
    { href: "/agent", label: "Your DigiSelf" },
    { href: "/agents", label: "All agents" },
    { href: "/fleet", label: "Fleet" },
    { href: "/account", label: user.email || "Account" },
  ] : [{ href: "/login", label: "Sign in" }]);
}
