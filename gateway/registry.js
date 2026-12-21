// 音源注册表。默认顺序：GDStudio 按 ID → 酷我波点 → 酷我移动 → GDStudio 搜索。
// 「优先音源」只调整族顺序，「停用」开关直接剔除整族。
import { setting } from "../i18n.js";
import gdstudio from "./sources/gdstudio.js";
import gdstudioSearch from "./sources/gdstudio-search.js";
import kuwoBodian from "./sources/kuwo-bodian.js";
import kuwoMobi from "./sources/kuwo-mobi.js";

export const ALL_PROVIDERS = [gdstudio, kuwoBodian, kuwoMobi, gdstudioSearch];

// testConnection 会传入设置弹窗里尚未保存的值；未传时才读已保存设置。
function read(settings, key) {
  if (settings && typeof settings === "object") {
    const value = settings[key];
    return value == null ? "" : String(value);
  }
  return setting(key);
}

export function providerList(settings) {
  const disabledGdstudio = read(settings, "disableGdstudio") === "true";
  const disabledKuwo = read(settings, "disableKuwo") === "true";
  return ALL_PROVIDERS.filter((provider) => (
    provider.family === "gdstudio" ? !disabledGdstudio : !disabledKuwo
  ));
}

export function orderedProviders(settings) {
  const list = providerList(settings);
  const prefer = read(settings, "prefer");
  if (prefer === "gdstudio") {
    return [...list.filter((provider) => provider.family === "gdstudio"), ...list.filter((provider) => provider.family !== "gdstudio")];
  }
  if (prefer === "kuwo") {
    return [...list.filter((provider) => provider.family === "kuwo"), ...list.filter((provider) => provider.family !== "kuwo")];
  }
  return list;
}
