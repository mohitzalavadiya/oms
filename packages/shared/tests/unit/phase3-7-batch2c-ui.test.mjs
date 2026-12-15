import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const repoRoot = resolve(import.meta.dirname, "../../../..");

test("Batch 2C UI Integration: ShipmentDetailPage & AmazonEasyShipPanel", async (t) => {
  const pageSrc = readFileSync(
    resolve(repoRoot, "apps/web/src/app/fulfilment/shipments/[shipmentId]/page.tsx"),
    "utf8"
  );
  const clientSrc = readFileSync(
    resolve(repoRoot, "apps/web/src/app/fulfilment/shipments/[shipmentId]/ShipmentDetailClient.tsx"),
    "utf8"
  );
  const panelSrc = readFileSync(
    resolve(repoRoot, "apps/web/src/components/fulfilment/AmazonEasyShipPanel.tsx"),
    "utf8"
  );

  await t.test("1. ShipmentDetailPage derives eligibility strictly from server-confirmed order", () => {
    assert.match(pageSrc, /marketplace.*=== "AMAZON"/);
    assert.match(pageSrc, /isEasyShipEligible/);
  });

  await t.test("2. ShipmentDetailClient mounts AmazonEasyShipPanel only for eligible Amazon orders", () => {
    assert.match(clientSrc, /easyShip\?\.isEligible === true/);
    assert.match(clientSrc, /<AmazonEasyShipPanel/);
  });

  await t.test("3. AmazonEasyShipPanel enforces ShippingLabel-only and kg/cm units", () => {
    assert.match(panelSrc, /documentType:\s*"ShippingLabel"/);
    assert.doesNotMatch(panelSrc, /\b(Invoice|Warranty|PackingSlip)\b/);
    assert.match(panelSrc, /Weight \(kg\)/);
    assert.match(panelSrc, /min="0\.011"/);
    assert.match(panelSrc, /max="22"/);
    assert.match(panelSrc, /EXPIRED_DELETED/);
    assert.match(panelSrc, /FAILED_PERMANENT/);
  });
});
