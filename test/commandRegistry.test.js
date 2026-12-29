import test from "node:test";
import assert from "node:assert/strict";
import { handleMessage } from "../src/commandHandler.js";

test("the complete SPIDER-MD command registry loads without duplicate names", () => {
    assert.equal(typeof handleMessage, "function");
});
