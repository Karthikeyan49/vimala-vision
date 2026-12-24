import { useSearchParams } from "react-router-dom";
import { ListTabs } from "@/components/raymond/ListTabs";
import { useAuth } from "@/contexts/AuthContext";
import Boms from "./Boms";
import Patterns from "./Patterns";
import Costing from "./Costing";
import StageWages from "./StageWages";
import { ProductionHome, ProductionLegacyRedirect } from "./ProductionPanel";

export function StandardsRedirect() { return <ProductionLegacyRedirect to="/production/setup" section="standards" />; }
export function PatternsRedirect() { return <ProductionLegacyRedirect to="/production/setup" section="patterns" />; }
export function CostingRedirect() { return <ProductionLegacyRedirect to="/production/setup" section="costing" />; }

export default function ManufacturingSetup() {
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const tabs = [
    ...(can(["production.view", "cutting.view"]) ? [{ value: "standards", label: "Cutting Standards", group: "Materials" }] : []),
    ...(can(["production.view", "cutting.view", "production.plan"]) ? [{ value: "patterns", label: "Patterns", group: "Materials" }] : []),
    ...(can("costing.view") ? [{ value: "costing", label: "Costing", group: "Costs" }] : []),
    ...(can("costing.view") ? [{ value: "wages", label: "Stage wages", group: "Costs" }] : []),
  ];
  const section = tabs.find((t) => t.value === params.get("section"))?.value ?? tabs[0]?.value;
  return <ProductionHome code="PR-11" title="Manufacturing Setup" description="Patterns, fabric and trims per piece, cost sheets and stage wages: set them once, and every work card is filled from them.">
    <ListTabs ariaLabel="Manufacturing setup" value={section ?? ""} tabs={tabs} onValueChange={(v) => setParams({ section: v })} />
    {section === "standards" && <Boms embedded />}
    {section === "patterns" && <Patterns embedded />}
    {section === "costing" && <Costing embedded />}
    {section === "wages" && <StageWages />}
  </ProductionHome>;
}
