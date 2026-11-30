import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

// jsdom has no layout engine, so the few browser APIs the app calls for scrolling are stubbed.
Element.prototype.scrollIntoView = () => {};
window.scrollTo = () => {};

afterEach(() => cleanup());
