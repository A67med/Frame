import { ArrowRight, ExternalLink } from "./icons";
import { useView } from "@/app/navigation/view";
import { requestAddonsTab } from "@/features/addons/views/addons/addons-types";
import { useT } from "@/lib/i18n";
import { openUrl } from "@/lib/window";
import { SButton, SRow, SSection } from "./ui";

const STREMBOXD_SITE = "https://stremboxd.com";

/**
 * Frame has no Letterboxd sign-in of its own. Stremboxd is a separate addon, so
 * this page only says where to get your own address and where to paste it.
 */
export function TrackersPanel() {
  const t = useT();
  const { setView } = useView();
  return (
    <div className="harbor-cascade flex flex-col gap-10">
      <SSection label={t("Letterboxd with Stremboxd")}>
        <SRow
          title={t("Get your addon address")}
          description={t(
            "Stremboxd is a separate addon with its own website. Set up your lists there and copy the address it gives you. Frame never asks for your Letterboxd password.",
          )}
          trailing={
            <SButton onClick={() => openUrl(STREMBOXD_SITE)}>
              {t("Open stremboxd.com")}
              <ExternalLink size={16} strokeWidth={2.2} />
            </SButton>
          }
        />
        <SRow
          title={t("Add it to Frame")}
          description={t(
            "Open Addons and paste the address into the Install from URL box. It works like any other addon, and you can remove it there at any time.",
          )}
          trailing={
            <SButton
              onClick={() => {
                requestAddonsTab("installed");
                setView("addons");
              }}
            >
              {t("Open Addons")}
              <ArrowRight size={16} strokeWidth={2.2} className="dir-icon" />
            </SButton>
          }
        />
      </SSection>
    </div>
  );
}
