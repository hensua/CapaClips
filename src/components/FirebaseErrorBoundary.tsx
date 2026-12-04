import React from 'react';

interface State {
  hasError: boolean;
  message: string;
}

export class FirebaseErrorBoundary extends React.Component<
  { children: React.ReactNode },
  State
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      message: error?.message || 'Error inesperado en la aplicación.',
    };
  }

  override render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-dvh bg-[#0B0D11] text-slate-100 flex items-center justify-center p-6">
          <div className="max-w-md w-full rounded-2xl bg-[#121620] border border-[#252E42] p-6 space-y-4">
            <h1 className="font-display text-lg font-bold text-white">
              Ocurrió un problema sincronizando tu perfil
            </h1>
            <p className="text-xs text-slate-300 leading-relaxed">
              Puedes recargar la página para restablecer la conexión con tu cuenta.
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="min-h-[40px] px-4 py-2 rounded-xl bg-[#E11D48] hover:bg-[#F43F5E] text-xs font-semibold text-white transition-colors"
            >
              Recargar CapaClip
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
