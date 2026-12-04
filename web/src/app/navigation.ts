const market = "/willowbay/index.html";

type Destination = { href: string; label: string };
export type NavigationItem = Destination & { pages?: Destination[] };

export function navigationItems(signedIn: boolean): NavigationItem[] {
  const marketLinks = [
    { href: "/digilife", label: "6h Exit" },
    { href: market + "#village", label: "Village" },
    {
      href: market + "#listings", label: "DigiListings",
      pages: [
        { href: market + "#listings", label: "Marketplace" },
        { href: "/specialists", label: "Specialists" },
        { href: "/templates", label: "Software & templates" },
      ],
    },
    { href: market + "#purchased", label: "Purchased" },
  ];
  if (!signedIn) return [...marketLinks, { href: "/login", label: "Sign in" }];
  return [
    ...marketLinks,
    { href: "/wallet", label: "Wallet" },
    {
      href: "/agents", label: "Agents",
      pages: [
        { href: "/agents", label: "All agents" },
        { href: "/fleet", label: "Fleet" },
      ],
    },
    {
      href: "/agent", label: "Me",
      pages: [
        { href: "/agent", label: "Your DigiSelf" },
        { href: "/account", label: "Account settings" },
      ],
    },
  ];
}
