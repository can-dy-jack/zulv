import { ExternalLink, Search, X } from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslation } from "../i18n/index.ts";
import { Button } from "../ui/Button.tsx";
import { SegmentedControl } from "../ui/SegmentedControl.tsx";
import {
  OPEN_SOURCE_DEPENDENCIES,
  REFERENCED_PROJECTS,
  type DependencyScope,
} from "./openSource.ts";
import styles from "./OpenSourcePage.module.css";
import { SettingsRow, SettingsSection } from "./primitives.tsx";

type ScopeFilter = "all" | DependencyScope;

/**
 * 开源致谢与依赖清单(设置 → 关于 → 开源致谢):
 * 区分「部分参考的开源项目」与「直接作为依赖包使用的开源项目」。
 */
export function OpenSourcePage() {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<ScopeFilter>("all");

  const needle = query.trim().toLowerCase();

  const referenced = useMemo(() => {
    if (needle === "") return REFERENCED_PROJECTS;
    return REFERENCED_PROJECTS.filter((project) => {
      const desc = t(`openSource.referenced.${project.id}`).toLowerCase();
      return (
        project.name.toLowerCase().includes(needle) ||
        project.repo.toLowerCase().includes(needle) ||
        project.license.toLowerCase().includes(needle) ||
        project.areas.some((area) => area.toLowerCase().includes(needle)) ||
        desc.includes(needle)
      );
    });
  }, [needle, t]);

  const dependencies = useMemo(() => {
    return OPEN_SOURCE_DEPENDENCIES.filter((dep) => {
      if (scope !== "all" && !dep.scopes.includes(scope)) return false;
      if (needle === "") return true;
      return (
        dep.name.toLowerCase().includes(needle) ||
        dep.packages.some((pkg) => pkg.toLowerCase().includes(needle)) ||
        dep.license.toLowerCase().includes(needle) ||
        dep.scopes.some((item) => item.toLowerCase().includes(needle))
      );
    });
  }, [needle, scope]);

  return (
    <div className={styles.page}>
      <div className={styles.toolbar}>
        <label className={styles.search}>
          <Search size={15} strokeWidth={1.75} className={styles.searchIcon} aria-hidden />
          <input
            type="text"
            className={styles.searchInput}
            value={query}
            placeholder={t("openSource.searchPlaceholder")}
            aria-label={t("openSource.searchPlaceholder")}
            spellCheck={false}
            onChange={(event) => setQuery(event.target.value)}
          />
          {query !== "" && (
            <Button
              variant="ghost"
              size="xs"
              icon
              aria-label={t("openSource.clearSearch")}
              onClick={() => setQuery("")}
            >
              <X size={12} strokeWidth={1.75} aria-hidden />
            </Button>
          )}
        </label>
      </div>

      <SettingsSection title={t("openSource.referencedTitle")}>
        <SettingsRow
          title={t("openSource.referencedCount", { count: referenced.length })}
          description={t("openSource.referencedDescription")}
        >
          {referenced.length === 0 ? (
            <div className={styles.empty}>{t("openSource.empty")}</div>
          ) : (
            <ul className={styles.refList}>
              {referenced.map((project) => (
                <li
                  key={project.id}
                  className={styles.refItem}
                  data-referenced-project={project.id}
                >
                  <div className={styles.refHead}>
                    <div className={styles.refTitleGroup}>
                      <a
                        className={styles.link}
                        href={project.url}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        <span>{project.name}</span>
                        <span className={styles.repo}>{project.repo}</span>
                        <ExternalLink size={12} strokeWidth={1.75} aria-hidden />
                      </a>
                    </div>
                    <span className={styles.licenseBadge}>{project.license}</span>
                  </div>
                  <p className={styles.refDesc}>{t(`openSource.referenced.${project.id}`)}</p>
                  <div className={styles.areas}>
                    {project.areas.map((area) => (
                      <code key={area} className={styles.areaTag}>
                        {area}
                      </code>
                    ))}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </SettingsRow>
      </SettingsSection>

      <SettingsSection title={t("openSource.dependenciesTitle")}>
        <SettingsRow
          title={t("openSource.dependenciesCount", { count: dependencies.length })}
          description={t("openSource.dependenciesDescription")}
          control={
            <SegmentedControl<ScopeFilter>
              value={scope}
              label={t("openSource.scopeLabel")}
              onChange={setScope}
              options={[
                { value: "all", label: t("openSource.scopes.all") },
                { value: "web", label: t("openSource.scopes.web") },
                { value: "server", label: t("openSource.scopes.server") },
                { value: "desktop", label: t("openSource.scopes.desktop") },
                { value: "shared", label: t("openSource.scopes.shared") },
              ]}
            />
          }
        >
          {dependencies.length === 0 ? (
            <div className={styles.empty}>{t("openSource.empty")}</div>
          ) : (
            <ul className={styles.depGrid}>
              {dependencies.map((dep) => (
                <li key={dep.name} className={styles.depCard} data-dependency={dep.name}>
                  <div className={styles.depMain}>
                    <a
                      className={styles.depLink}
                      href={dep.url}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      <span className={styles.depName}>{dep.name}</span>
                      <ExternalLink
                        size={11}
                        strokeWidth={1.75}
                        className={styles.depExt}
                        aria-hidden
                      />
                    </a>
                    {dep.packages.length > 1 && (
                      <div className={styles.depPackages}>
                        {dep.packages.map((pkg) => (
                          <code key={pkg} className={styles.depPackage}>
                            {pkg}
                          </code>
                        ))}
                      </div>
                    )}
                    <div className={styles.depMeta}>
                      {dep.scopes.map((item) => (
                        <span key={item} className={styles.scopeTag}>
                          {t(`openSource.scopes.${item}`)}
                        </span>
                      ))}
                    </div>
                  </div>
                  <span className={styles.licenseBadge}>{dep.license}</span>
                </li>
              ))}
            </ul>
          )}
        </SettingsRow>
      </SettingsSection>
    </div>
  );
}
