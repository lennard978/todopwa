import type { ReactElement } from "react";

export const Logo = (): ReactElement => {
  return (
    <>
      <header className="flex items-center justify-center">
        <h1 className="text-2xl text-gray-400 mt-10 font-bold uppercase">
          Todo
        </h1>
      </header>
    </>
  );
};
