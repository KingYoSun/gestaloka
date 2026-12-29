export function learningPreviewNote(
  replacesSkill: boolean,
  capacityMessage?: string,
): string {
  if (replacesSkill)
    return "失う元技能に選んだだけでは、加点の対象に入りません。練習の題材や根拠にも選んだ技能は、今回の習得に役立つかを内容で照合します。";
  return (
    capacityMessage ??
    "失う元技能を選んでいないので、成功しても今までの技能は残ります。置き換えるときは「発展・統合で失う元技能」で選んでください。"
  );
}
