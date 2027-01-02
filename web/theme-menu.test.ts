import { beforeEach, describe, expect, it, vi } from "vitest";
import { isVNode, ref } from "vue";

const scheme = vi.hoisted(() => ({ set: vi.fn((_value: string) => undefined) }));
const colorScheme = ref("dark");
vi.mock("frappe-ui", () => ({
	useColorScheme: () => ({
		colorScheme,
		setColorScheme: (value: string) => {
			scheme.set(value);
			colorScheme.value = value;
		},
	}),
}));

const { useThemeMenu } = await import("./theme-menu");

beforeEach(() => {
	colorScheme.value = "dark";
	scheme.set.mockReset();
});

describe("useThemeMenu", () => {
	it("lists the three themes with the active one selected", () => {
		const menu = useThemeMenu()();
		expect(menu.submenu).toHaveLength(3);
		expect(menu.submenu.map((item) => item.selected)).toEqual([false, true, false]);
	});

	it("draws a check only beside the selected item", () => {
		const [light] = useThemeMenu()().submenu;
		const check = light?.slots.suffix({ selected: true });
		expect(isVNode(check)).toBe(true);
		expect(light?.slots.suffix({ selected: false })).toBeNull();
	});

	it("sets the theme, and the selection follows", () => {
		const item = useThemeMenu();
		item().submenu[0]?.onClick();
		expect(scheme.set).toHaveBeenCalledWith("light");
		expect(item().submenu.map((each) => each.selected)).toEqual([true, false, false]);
		item().submenu[2]?.onClick();
		expect(scheme.set).toHaveBeenLastCalledWith("system");
		expect(item().submenu.map((each) => each.selected)).toEqual([false, false, true]);
	});
});
