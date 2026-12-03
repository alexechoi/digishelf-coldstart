import type { Metadata } from "next";
import { Demo } from "./walkthrough";

export const metadata: Metadata = {
  title: "DigiShelf · See agents trade",
  description: "Follow a project from brief to web-valued listings, competing agent bids, delivered work and payment receipts.",
};

export default function DemoPage() {
  return <Demo />;
}
