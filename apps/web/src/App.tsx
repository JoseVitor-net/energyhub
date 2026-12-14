import {useEffect, useState} from 'react';
import {useQueryClient} from '@tanstack/react-query';
import {Navigate, Route, Routes, useLocation, useNavigate} from 'react-router-dom';
import {AppShell} from '@astryxdesign/core/AppShell';
import {SideNav, SideNavHeading, SideNavItem, SideNavSection} from '@astryxdesign/core/SideNav';
import {TopNav} from '@astryxdesign/core/TopNav';
import {VStack, HStack} from '@astryxdesign/core/Layout';
import {Text, Heading} from '@astryxdesign/core/Text';
import {Badge} from '@astryxdesign/core/Badge';
import {Button} from '@astryxdesign/core/Button';
import {Icon} from '@astryxdesign/core/Icon';
import {StatusDot} from '@astryxdesign/core/StatusDot';
import {Avatar} from '@astryxdesign/core/Avatar';
import {
  ArrowRightOnRectangleIcon,
  BoltIcon,
  ClockIcon,
  Cog6ToothIcon,
  CpuChipIcon,
  DocumentChartBarIcon,
  HomeIcon,
  UserGroupIcon,
} from '@heroicons/react/24/outline';
import OverviewPage from './pages/dashboard';
import MonitoringPage from './pages/monitoring';
import DevicesPage from './pages/devices';
import DeviceFormPage from './pages/device-form';
import DeviceDetailPage from './pages/device-detail';
import HistoryPage from './pages/history';
import ReportsPage from './pages/reports';
import SettingsPage from './pages/settings';
import LoginPage from './pages/login';
import UsersPage from './pages/users';
import {addSamples, getState, purgeSeededSimulators, setDeviceStatus, upsertApiDevice, useEnergyStore} from './lib/store';
import {
  apiHealth,
  apiLogout,
  apiMe,
  connectionKind,
  fetchApiDevices,
  fetchApiTelemetry,
  subscribeApiTelemetry,
} from './lib/api';
import {
  ROLE_LABEL,
  logout,
  updateSessionUser,
  useSession,
} from './lib/auth';
import {fmtBrl, fmtWatts} from './lib/format';
import {currentTotalWatts, effectiveConnectionStatus, latestByDevice} from './lib/energy';
import {useNow} from './lib/useNow';
import {BrandMark} from './components/brand';

const NAV_ITEMS = [
  {path: '/', label: 'Visão geral', icon: HomeIcon},
  {path: '/monitoramento', label: 'Monitoramento', icon: BoltIcon},
  {path: '/equipamentos', label: 'Equipamentos', icon: CpuChipIcon},
  {path: '/historico', label: 'Histórico', icon: ClockIcon},
  {path: '/relatorios', label: 'Relatórios', icon: DocumentChartBarIcon},
  {path: '/configuracoes', label: 'Configurações', icon: Cog6ToothIcon},
];

function pageTitle(pathname: string): string {
  if (pathname.startsWith('/usuarios')) return 'Usuários e permissões';
  if (pathname.startsWith('/equipamentos/novo')) return 'Novo equipamento';
  if (pathname.startsWith('/equipamentos/')) return 'Detalhes do equipamento';
  return (
    NAV_ITEMS.find(item => item.path !== '/' && pathname.startsWith(item.path))?.label ??
    'Visão geral'
  );
}

export default function App() {
  const navigate = useNavigate();
  const location = useLocation();
  const {devices, samples, settings} = useEnergyStore();
  const session = useSession();
  // Branded opening: a short animated splash, once per browser session and
  // skipped entirely for reduced-motion users.
  const [intro, setIntro] = useState(
    () =>
      typeof window !== 'undefined' &&
      !window.matchMedia('(prefers-reduced-motion: reduce)').matches &&
      window.sessionStorage.getItem('energyhub.introSeen') !== '1',
  );
  useEffect(() => {
    if (!intro) return;
    window.sessionStorage.setItem('energyhub.introSeen', '1');
    const to = window.setTimeout(() => setIntro(false), 1350);
    return () => window.clearTimeout(to);
  }, [intro]);

  // Reconnect UX (pattern from ObraFlow): when the network returns or the
  // tab comes back to front, revalidate health and refresh query data.
  const queryClient = useQueryClient();
  useEffect(() => {
    const revalidate = () => {
      if (!navigator.onLine) return;
      void apiHealth().then(ok => {
        if (ok) void queryClient.invalidateQueries();
      });
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') revalidate();
    };
    window.addEventListener('online', revalidate);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('online', revalidate);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [queryClient]);

  // Keep the session honest: an expired/revoked token sends the user back to
  // the login panel, and a role changed by the admin is picked up right away.
  useEffect(() => {
    if (!session) return;
    let cancelled = false;
    void apiMe(session.token).then(user => {
      if (cancelled) return;
      if (user === 'unauthorized') {
        logout();
        return;
      }
      if (user) updateSessionUser(user);
    });
    return () => {
      cancelled = true;
    };
  }, [session?.id, session?.token]);

  const nowTick = useNow(15_000);
  const latestById = latestByDevice(samples);
  const onlineCount = devices.filter(
    d =>
      effectiveConnectionStatus(d.connectionStatus, latestById.get(d.id)?.timestamp, nowTick.getTime()) ===
      'online',
  ).length;

  // API telemetry bridge: backend samples are matched to local devices by
  // externalId (agent, MQTT connectors and the Midea bridge all feed here).
  useEffect(() => {
    if (!session) return;
    const token = session.token;
    let unsubscribe: (() => void) | undefined;
    let cancelled = false;
    (async () => {
      const ok = await apiHealth();
      if (!ok || cancelled) return;
      // Merge API-registered devices (agent/Midea) into the panel store.
      try {
        const apiDevices = await fetchApiDevices(token);
        if (apiDevices && !cancelled) {
          // Real mode: once the API has user-added devices, drop the local
          // simulated demo fleet so the panel shows only real equipment.
          if (apiDevices.some(d => d.source !== 'simulator')) purgeSeededSimulators();
          for (const apiDevice of apiDevices) {
            const localId = upsertApiDevice(apiDevice);
            if (apiDevice.connectionStatus) setDeviceStatus(localId, apiDevice.connectionStatus);
            const apiSamples = await fetchApiTelemetry(token, apiDevice.id, 500);
            if (apiSamples && apiSamples.length > 0) {
              addSamples(
                apiSamples.map(s => ({
                  id: s.id ?? `${localId}@${s.timestamp}@${s.source ?? 'rest'}`,
                  deviceId: localId,
                  timestamp: s.timestamp,
                  watts: s.watts,
                  voltageV: s.voltageV ?? null,
                  currentA: s.currentA ?? null,
                  cumulativeKwh: s.cumulativeKwh ?? null,
                  source: s.source ?? 'rest',
                  externalId: s.externalId ?? apiDevice.externalId,
                  estimated: s.estimated ?? false,
                  batteryPct: s.batteryPct ?? null,
                  powerState: s.powerState ?? null,
                })),
              );
            }
          }
        }
      } catch {
        // merge is best-effort; live socket samples still flow below
      }
      try {
        const off = await subscribeApiTelemetry(payload => {
          const local = getState().devices.find(
            d => d.externalId === payload.deviceExternalId,
          );
          if (!local) return;
          addSamples([
            {
              id: `${local.id}@${payload.timestamp}@${payload.source ?? 'rest'}`,
              deviceId: local.id,
              timestamp: payload.timestamp,
              watts: payload.watts,
              voltageV: payload.voltageV ?? null,
              currentA: payload.currentA ?? null,
              cumulativeKwh: payload.cumulativeKwh ?? null,
              source: payload.source ?? 'rest',
              externalId: payload.externalId ?? local.externalId,
              estimated: payload.estimated ?? false,
              batteryPct: payload.batteryPct ?? null,
              powerState: payload.powerState ?? null,
            },
          ]);
        });
        if (cancelled) off();
        else unsubscribe = off;
      } catch {
        // API feed unavailable — local devices keep working offline.
      }
    })();
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [session?.id, session?.token]);

  const isSelected = (path: string) =>
    path === '/'
      ? location.pathname === '/'
      : location.pathname.startsWith(path);

  // Hard gate: without a real API session, only the login panel renders.
  if (!session) return <LoginPage />;

  if (intro) {
    return (
      <VStack
        minHeight="100dvh"
        hAlign="center"
        justify="center"
        gap={5}
        className="eh-splash"
      >
        <BrandMark size={96} glow className="eh-splash-mark" />
        <VStack gap={1} align="center">
          <Heading level={1} className="eh-splash-word">
            ENERGYHUB
          </Heading>
          <Text type="supporting" color="secondary">
            ENERGY INTELLIGENCE
          </Text>
        </VStack>
        <VStack className="eh-splash-bar" />
        <Text type="supporting" color="secondary">
          Conectando à sua central de energia
        </Text>
      </VStack>
    );
  }

  const totalWattsNow = currentTotalWatts(samples, nowTick);
  const currentTitle = pageTitle(location.pathname);

  return (
    <AppShell
      sideNav={
        <SideNav
          header={
            <SideNavHeading
              superheading="ENERGY INTELLIGENCE"
              heading="ENERGYHUB"
              icon={<BrandMark size={34} />}
              headingHref="/"
            />
          }
          footer={
            <VStack gap={1}>
              <HStack gap={2} vAlign="center">
                <StatusDot
                  variant={onlineCount > 0 ? 'success' : 'neutral'}
                  label={`${onlineCount} equipamentos online`}
                  isPulsing={onlineCount > 0}
                />
                <Text type="supporting">
                  {onlineCount}/{devices.length} online
                </Text>
              </HStack>
              <Text type="supporting" color="secondary">
                Tarifa {fmtBrl(settings.tariffBrlPerKwh)}/kWh · dados reais
              </Text>
            </VStack>
          }
        >
          <SideNavSection title="Painel">
            {NAV_ITEMS.map(item => (
              <SideNavItem
                key={item.path}
                label={item.label}
                icon={<Icon icon={item.icon} size="sm" />}
                isSelected={isSelected(item.path)}
                onClick={() => navigate(item.path)}
                endContent={
                  item.path === '/equipamentos' ? (
                    <Badge label={String(devices.length)} variant="neutral" />
                  ) : undefined
                }
              />
            ))}
          </SideNavSection>
          {session.role === 'admin' ? (
            <SideNavSection title="Administração">
              <SideNavItem
                label="Usuários e permissões"
                icon={<Icon icon={UserGroupIcon} size="sm" />}
                isSelected={isSelected('/usuarios')}
                onClick={() => navigate('/usuarios')}
              />
            </SideNavSection>
          ) : null}
        </SideNav>
      }
      topNav={
        <TopNav
          startContent={
            <HStack gap={2} vAlign="center">
              <Text type="supporting" color="secondary">
                EnergyHub
              </Text>
              <Text type="supporting" color="secondary">
                /
              </Text>
              <Text type="body" weight="semibold">
                {currentTitle}
              </Text>
            </HStack>
          }
          endContent={
            <HStack gap={3} vAlign="center">
              <Badge label={connectionKind()} variant="neutral" />
              <HStack gap={2} vAlign="center" className="eh-live-pill">
                <Text type="supporting">
                  {devices.length > 0 ? fmtWatts(totalWattsNow) : 'Sem dados'}
                </Text>
              </HStack>
              <HStack gap={2} vAlign="center" className="eh-topbar-user">
                <Avatar name={session.name || session.email} size="sm" />
                <VStack gap={0}>
                  <Text type="supporting" weight="semibold">
                    {session.name}
                  </Text>
                  <Text type="supporting" color="secondary">
                    {ROLE_LABEL[session.role]}
                  </Text>
                </VStack>
              </HStack>
              <Button
                label="Sair"
                variant="ghost"
                size="sm"
                isIconOnly
                icon={<Icon icon={ArrowRightOnRectangleIcon} size="sm" />}
                onClick={() => {
                  void apiLogout(session.token);
                  logout();
                  navigate('/login');
                }}
              />
            </HStack>
          }
        />
      }
    >
      <Routes>
        <Route path="/" element={<OverviewPage />} />
        <Route path="/monitoramento" element={<MonitoringPage />} />
        <Route path="/equipamentos" element={<DevicesPage />} />
        <Route path="/equipamentos/novo" element={<DeviceFormPage />} />
        <Route path="/equipamentos/:id" element={<DeviceDetailPage />} />
        <Route path="/equipamentos/:id/editar" element={<DeviceFormPage />} />
        <Route path="/historico" element={<HistoryPage />} />
        <Route path="/relatorios" element={<ReportsPage />} />
        <Route path="/configuracoes" element={<SettingsPage />} />
        <Route path="/usuarios" element={<UsersPage />} />
        <Route path="/login" element={<LoginPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </AppShell>
  );
}
