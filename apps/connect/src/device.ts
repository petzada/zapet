// Celular ou computador: no celular, código de pareamento; no computador, QR (D-107).
interface UaData {
  readonly mobile?: boolean;
}

export function isPhoneDevice(
  nav: Pick<Navigator, 'userAgent'> & { readonly userAgentData?: UaData } = navigator,
): boolean {
  if (typeof nav.userAgentData?.mobile === 'boolean') return nav.userAgentData.mobile;
  return /Android|iPhone|iPod|Mobile|Windows Phone|Opera Mini/i.test(nav.userAgent);
}
