// @vitest-environment happy-dom
import { mount } from "@vue/test-utils";
import { describe, expect, it, vi } from "vitest";
import CreditBar from "./CreditBar.vue";

vi.mock("frappe-ui", async () => {
	const { defineComponent, h } = await import("vue");
	return {
		Progress: defineComponent({
			props: { value: Number },
			setup: (props) => () => h("progress", { value: props.value, max: 100 }),
		}),
	};
});
vi.mock("../lib/format", () => ({ credits: (amount: number) => String(amount) }));

function bar(used: number, limit: number) {
	const wrapper = mount(CreditBar, { props: { used, limit } });
	const progress = wrapper.get("progress");
	return { text: wrapper.text(), value: Number(progress.attributes("value")) };
}

describe("CreditBar", () => {
	it("shows credits used against the limit and computes the ratio", () => {
		expect(bar(20, 100)).toEqual({ text: "20 / 100", value: 20 });
		expect(bar(80, 100)).toEqual({ text: "80 / 100", value: 80 });
	});

	it("clamps progress at 100% when usage exceeds the limit", () => {
		const shown = bar(150, 100);
		expect(shown.text).toBe("150 / 100");
		expect(shown.value).toBe(100);
	});

	it("clamps to 100 when limit is 0 and usage is non-negative, and 0 when usage is negative", () => {
		expect(bar(5, 0).value).toBe(100);
		expect(bar(0, 0).value).toBe(100);
		expect(bar(-1, 0).value).toBe(0);
	});
});
