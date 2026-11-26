import { useState } from "react";
import { useI18n } from "../i18n";
import { SelectMenu } from "../components/SelectMenu";
import { desktop, isDesktop } from "../desktop/runtime";
import { useDesktopPreferences } from "../hooks/useDesktopPreferences";
import { notificationSoundWav } from "./notificationSoundImport";
import { pushToast } from "./ToastContainer";

export const NotificationsTab = ({ active = true }: { active?: boolean }) => {
  const { t } = useI18n();
  const desktopRuntime = isDesktop();
  const { preferences, error, update } = useDesktopPreferences();
  const [soundImporting, setSoundImporting] = useState(false);

  const setNotificationSound = async (value: string) => {
    try {
      let sound = preferences!.notificationSound;
      if (value === "choose-custom") {
        setSoundImporting(true);
        const selected = await desktop()!.preferences.pickNotificationSound();
        if (selected === null) return;
        const saved = await desktop()!.preferences.importNotificationSound({
          name: selected.name,
          wav: await notificationSoundWav(selected.bytes),
        });
        sound = saved.notificationSound;
      } else {
        sound = value === "custom" ? sound : value as "default" | "classic" | "none";
        await update({ notificationSound: sound });
      }
      await desktop()!.preferences.previewNotificationSound(sound);
    } catch (reason) {
      pushToast(reason instanceof Error ? reason.message : String(reason), "error");
    } finally {
      setSoundImporting(false);
    }
  };

  if (!desktopRuntime) {
    return (
      <div className="settings-general-groups">
        <section className="settings-group">
          <div className="settings-card">
            <div className="settings-row settings-row-compact">
              <div className="settings-row-copy">
                <div className="settings-row-title">{t("桌面通知")}</div>
                <div className="settings-row-description">{t("桌面通知与提示音仅在桌面应用中可用。")}</div>
              </div>
            </div>
          </div>
        </section>
      </div>
    );
  }

  if (error) return <p className="settings-inline-error" role="alert">{error}</p>;
  if (!preferences) return <p className="settings-page-note" role="status">{t("正在读取桌面设置…")}</p>;

  return (
    <div className="settings-general-groups">
      <section className="settings-group">
        <div className="settings-card">
          <div className="settings-row settings-row-compact">
            <div className="settings-row-copy">
              <div className="settings-row-title">{t("轮次完成通知")}</div>
              <div className="settings-row-description">{t("设置 MiniCode 完成后何时提醒你")}</div>
            </div>
            <div className="settings-row-control">
              <SelectMenu
                ariaLabel={t("轮次完成通知")}
                className="settings-select settings-select-regular"
                align="end"
                disabled={!active}
                value={preferences.turnCompletionNotifications}
                onValueChange={(value) => void update({ turnCompletionNotifications: value as typeof preferences.turnCompletionNotifications })}
              >
                <option value="never">{t("从不")}</option>
                <option value="onlyWhenUnfocused">{t("仅在应用未聚焦时")}</option>
                <option value="always">{t("始终")}</option>
              </SelectMenu>
            </div>
          </div>
          {([
            ["permissionNotifications", t("启用权限通知"), t("当对话中需要你批准时显示提醒")],
            ["questionNotifications", t("启用问题通知"), t("当对话中有人提问时显示提醒")],
          ] as const).map(([key, label, description]) => (
            <div className="settings-row settings-row-compact" key={key}>
              <div className="settings-row-copy">
                <div className="settings-row-title">{label}</div>
                <div className="settings-row-description">{description}</div>
              </div>
              <div className="settings-row-control">
                <button
                  type="button"
                  className="settings-toggle"
                  role="switch"
                  aria-label={label}
                  aria-checked={preferences[key]}
                  data-active={preferences[key]}
                  disabled={!active}
                  onClick={() => void update({ [key]: !preferences[key] })}
                >
                  <span />
                </button>
              </div>
            </div>
          ))}
          <div className="settings-row settings-row-compact">
            <div className="settings-row-copy">
              <div className="settings-row-title">{t("通知提示音")}</div>
              <div className="settings-row-description">{t("任务完成、请求权限和提问时的提示音")}</div>
            </div>
            <div className="settings-row-control">
              <SelectMenu
                ariaLabel={t("通知提示音")}
                className="settings-select settings-select-regular"
                align="end"
                disabled={!active || soundImporting}
                value={typeof preferences.notificationSound === "object" ? "custom" : preferences.notificationSound}
                onValueChange={(value) => void setNotificationSound(value)}
              >
                <option value="default">{t("默认")}</option>
                <option value="classic">{t("经典")}</option>
                <option value="none">{t("无")}</option>
                {typeof preferences.notificationSound === "object" && (
                  <option value="custom">{preferences.notificationSound.name}</option>
                )}
                <option value="choose-custom">{t("选择自定义声音…")}</option>
              </SelectMenu>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
};
