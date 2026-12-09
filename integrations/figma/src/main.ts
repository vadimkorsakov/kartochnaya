import { DEFAULT_WINDOW } from './window-size.ts';
import { controller } from './controller.ts';

declare const __F2_DEV__: boolean;
figma.ui.onmessage = controller(figma, __F2_DEV__);
figma.showUI(__html__, { ...DEFAULT_WINDOW, themeColors: true });
