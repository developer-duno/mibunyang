/** 회원가입 화면 주소 — `/signup`·`/signup/`(쿼리는 pathname 에 안 들어온다). App 의 첫 탭과 useUrlSync 가 같이 쓴다 */
export const SIGNUP_PATH = "/signup";

export const isSignupPath = (pathname: string): boolean => /^\/signup\/?$/.test(pathname);
