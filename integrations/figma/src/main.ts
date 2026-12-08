import { controller } from './controller.ts';

declare const __F2_DEV__: boolean;
figma.ui.onmessage = controller(figma, __F2_DEV__);
figma.showUI(__html__, { width: 390, height: 520, themeColors: true });
