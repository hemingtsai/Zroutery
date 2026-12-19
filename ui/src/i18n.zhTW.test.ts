import { describe, expect, it } from "vitest";
import { zhTW } from "./i18n.zhTW";

/*
 * A fixed list of common simplified-only characters, rather than a
 * script conversion or a guess about each glyph. Every character here has a
 * distinct standard Traditional form (for example 们 -> 們, 国 -> 國,
 * 体 -> 體, 这 -> 這, 说 -> 說, 时 -> 時, 会 -> 會), so finding one in the
 * zh-TW dictionary is a leak, not a phrase choice. Characters that are shared
 * between the two scripts or that have legitimate Traditional uses (such as
 * 台, 里, 后, 面, 内, 于, 并, 志, 注, 范, 采) are deliberately left out to
 * avoid false positives. This is a purity guard for known simplified forms,
 * not a complete converter; a mixed-script character outside this list still
 * needs human review.
 */
const SIMPLIFIED_ONLY_CHARS =
  "万与专东丢两个为举义习产仅从们价优会传伪体储关写冲决况减凭击则创删剥务动励区协单却历参发变叠号听启响围图块声处备复够头夹奖学实审对导将尝尽层屉属币带库应开异弃张强归当录径态总悬户执扩护报拦择挡损换据携撑数断无旧时显晋暂机杂权条来极构标栏样档检槛残汇没浅测浏滚满点热状独环现监盖盘码确离种称稳笔筛签简类级纹线练组细终经绑结绕给绝统继绪续维缓编网联肤胜脚节获补装见观规视览觉触计认训议记许论设访证评识词译试话询该语误说请读调败账质贴费踪轨转轮载较辑输达迁过运还这进远连迟迹适选遗释针钟钥钮钱销锁错键长门闭问闲间阈队阶际随隐难静页项顺须预领题额风馈验骤齐" +
  "爱买卖车马鸟鱼龙龟电飞乡书乐乔亲亿们国体";
const SIMPLIFIED_ONLY = new Set(SIMPLIFIED_ONLY_CHARS);

function simplifiedIn(text: string): string[] {
  return [...new Set([...text].filter((char) => SIMPLIFIED_ONLY.has(char)))];
}

describe("zh-TW simplified-character purity", () => {
  it("contains no simplified-only character in any translation value", () => {
    const offenders = Object.entries(zhTW)
      .map(([key, value]) => [key, simplifiedIn(value)] as const)
      .filter(([, found]) => found.length > 0)
      .map(([key, found]) => `${key}: ${found.join("")}`);
    expect(offenders).toEqual([]);
  });

  it("flags common simplified forms without flagging Traditional forms", () => {
    expect(simplifiedIn("们国体爱")).toEqual(["们", "国", "体", "爱"]);
    expect(simplifiedIn("們國體愛")).toEqual([]);
  });
});
