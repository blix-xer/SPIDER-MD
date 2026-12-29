import test from "node:test";
import assert from "node:assert/strict";
import { utilityExtraPlugins } from "../src/plugins/utilityExtras.js";

test("approved utility commands are registered exactly once", () => {
    const names = utilityExtraPlugins.map(plugin => plugin.name);
    for (const name of ["compress", "edit", "unedit", "news", "voicemail", "apk"]) {
        assert.ok(names.includes(name), `missing .${name}`);
    }
    assert.equal(new Set(names).size, names.length);
    assert.ok(!names.includes("storage"));
});

test("utility command handlers expose valid plugin contracts", () => {
    for (const plugin of utilityExtraPlugins) {
        assert.equal(typeof plugin.execute, "function");
        assert.ok(plugin.description);
        assert.ok(plugin.category);
    }
});
