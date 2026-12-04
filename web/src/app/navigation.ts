const market = "/willowbay/index.html";

export function navigationItems(signedIn: boolean) {
  const marketLinks = [
    { href: "/digilife", label: "6h Exit" },
    { href: "/specialists", label: "Specialists" },
    { href: market + "#village", label: "Village" },
    { href: market + "#listings", label: "DigiListings" },
    { href: market + "#purchased", label: "Purchased" },
  ];
  return marketLinks.concat(signedIn ? [
    { href: "/wallet", label: "Wallet" },
    { href: "/agent", label: "Your DigiSelf" },
    { href: "/agents", label: "All agents" },
    { href: "/fleet", label: "Fleet" },
    { href: "/account", label: "Account" },
  ] : [{ href: "/login", label: "Sign in" }]);
}
