// 本机的局域网地址：启动时打印的访问地址和设置页的看板链接都用它，两处保持一致。
import os from 'node:os';

// 名字像虚拟网卡的排到后面（Hyper-V、虚拟机、WSL、容器、组网工具等）
const VIRTUAL = /vEthernet|VMware|VirtualBox|Hyper-V|WSL|docker|vbox|Loopback|Tailscale|ZeroTier/i;

/** 返回 [{ ip, name }]，真实网卡在前；不含回环地址和 169.254 开头的无效地址 */
export function lanHosts() {
  const list = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs || []) {
      if (a.family !== 'IPv4' || a.internal || a.address.startsWith('169.254.')) continue;
      list.push({ ip: a.address, name, virtual: VIRTUAL.test(name) });
    }
  }
  list.sort((a, b) => a.virtual - b.virtual);
  return list.map(({ ip, name }) => ({ ip, name }));
}
