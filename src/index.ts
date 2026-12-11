import "./ui/blue-frigate-card";

declare global { interface Window { customCards?: Array<Record<string, unknown>> } }
window.customCards = window.customCards ?? [];
window.customCards.push({ type: "blue-frigate-card", name: "Blue Frigate Card", description: "Persistent-player Frigate timeline card" });
