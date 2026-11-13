import back from "../back.jpg";
import type { ReactElement } from "react";

const Hero = (): ReactElement => {
  return (
    <>
      <section className="hero">
        <img src={back} alt="" aria-hidden="true" />
      </section>
    </>
  );
};

export default Hero;
